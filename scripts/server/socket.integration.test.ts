import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { emitAttendanceUpdate, attendanceConversationRoom } from "../../src/lib/attendance-socket";
import { revokeUserAttendanceRooms, setupSocket, type SocketSetupDependencies } from "../../src/server/socket";

const sessionId = "synthetic-session";
const remoteJid = "12025550123@s.whatsapp.net";

function waitFor<T>(socket: ClientSocket, event: string, timeout = 1000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for ${event}`));
    }, timeout);
    const onEvent = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    socket.once(event, onEvent);
  });
}

async function expectNoEvent(socket: ClientSocket, event: string) {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      resolve();
    }, 75);
    const onEvent = () => {
      clearTimeout(timer);
      reject(new Error(`Unexpected ${event} event`));
    };
    socket.once(event, onEvent);
  });
}

test("Socket.IO enforces authentication, room isolation, transfer revocation, and reconnect authorization", async t => {
  const assignments = new Map([[`${sessionId}:${remoteJid}`, "handler-a"]]);
  const users = new Map([
    ["owner", { id: "owner", role: "OWNER" }],
    ["handler-a", { id: "handler-a", role: "STAFF" }],
    ["handler-b", { id: "handler-b", role: "STAFF" }],
    ["reader", { id: "reader", role: "STAFF" }],
  ]);
  const dependencies: SocketSetupDependencies = {
    async authenticate(socket) {
      const id = socket.handshake.auth.userId;
      return typeof id === "string" ? users.get(id) ?? null : null;
    },
    async isSessionOwner(user, requestedSession) {
      return user.role === "SUPERADMIN" || (user.id === "owner" && requestedSession === sessionId);
    },
    async getAttendance(_user, requestedSession, jid) {
      const assignedUserId = assignments.get(`${requestedSession}:${jid}`);
      return assignedUserId
        ? { ok: true, value: { state: "HUMAN_ACTIVE", assignedUserId } }
        : { ok: false };
    },
  };

  const server = createServer();
  const io = new Server(server, { path: "/socket.io", transports: ["websocket"] });
  setupSocket(io, dependencies);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const allowTestPort = (globalThis as typeof globalThis & {
    __waAkgAllowLoopbackPort?: (port: number) => void;
  }).__waAkgAllowLoopbackPort;
  if (typeof allowTestPort !== "function") throw new Error("Loopback test port guard unavailable");
  allowTestPort(address.port);
  const url = `http://127.0.0.1:${address.port}`;
  const clients: ClientSocket[] = [];

  const connect = async (id: string) => {
    const client = createClient(url, {
      path: "/socket.io",
      transports: ["websocket"],
      reconnection: false,
      autoConnect: false,
      auth: { userId: id },
    });
    clients.push(client);
    const connected = waitFor(client, "connect");
    client.connect();
    await connected;
    return client;
  };

  t.after(async () => {
    for (const client of clients) client.disconnect();
    await new Promise<void>(resolve => io.close(() => resolve()));
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const owner = await connect("owner");
  const handlerA = await connect("handler-a");
  const handlerB = await connect("handler-b");
  const reader = await connect("reader");

  const denied = createClient(url, {
    path: "/socket.io",
    transports: ["websocket"],
    reconnection: false,
    autoConnect: false,
  });
  clients.push(denied);
  const connectError = waitFor<{ message: string }>(denied, "connect_error");
  denied.connect();
  assert.match((await connectError).message, /Unauthorized/);

  const sessionDenied = waitFor<{ sessionId: string }>(handlerA, "session-access-denied");
  owner.emit("join-session", sessionId);
  handlerA.emit("join-session", sessionId);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(await sessionDenied, { sessionId });

  handlerA.emit("join-conversation", { sessionId, remoteJid });
  await new Promise(resolve => setTimeout(resolve, 25));
  const conversationRoom = attendanceConversationRoom(sessionId, remoteJid, "handler-a");
  const firstMessage = waitFor<{ content: string }>(handlerA, "message.update");
  io.to(conversationRoom).emit("message.update", { content: "synthetic assigned update" });
  assert.deepEqual(await firstMessage, { content: "synthetic assigned update" });

  const handlerBDenied = waitFor<{ sessionId: string }>(handlerB, "conversation-access-denied");
  const readerDenied = waitFor<{ sessionId: string }>(reader, "conversation-access-denied");
  handlerB.emit("join-conversation", { sessionId, remoteJid });
  reader.emit("join-conversation", { sessionId, remoteJid });
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(await handlerBDenied, { sessionId });
  assert.deepEqual(await readerDenied, { sessionId });

  const ownerUpdates: unknown[] = [];
  owner.on("attendance:update", update => ownerUpdates.push(update));
  const ownerUpdate = waitFor(owner, "attendance:update");
  emitAttendanceUpdate(io, sessionId, { type: "state", jid: remoteJid }, ["owner"]);
  await ownerUpdate;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(ownerUpdates.length, 1, "union targeting must not duplicate updates");

  assignments.set(`${sessionId}:${remoteJid}`, "handler-b");
  await revokeUserAttendanceRooms(io, "handler-a", sessionId);
  const oldHandlerDenied = waitFor<{ sessionId: string }>(handlerA, "conversation-access-denied");
  handlerA.emit("join-conversation", { sessionId, remoteJid });
  assert.deepEqual(await oldHandlerDenied, { sessionId });
  io.to(conversationRoom).emit("message.update", { content: "must not reach former handler" });
  await expectNoEvent(handlerA, "message.update");

  const handlerBMessage = waitFor<{ content: string }>(handlerB, "message.update");
  handlerB.emit("join-conversation", { sessionId, remoteJid });
  await new Promise(resolve => setTimeout(resolve, 25));
  io.to(attendanceConversationRoom(sessionId, remoteJid, "handler-b"))
    .emit("message.update", { content: "synthetic transferred update" });
  assert.deepEqual(await handlerBMessage, { content: "synthetic transferred update" });

  handlerB.disconnect();
  assignments.set(`${sessionId}:${remoteJid}`, "handler-a");
  handlerB.on("connect", () => handlerB.emit("join-conversation", { sessionId, remoteJid }));
  const reconnectDenied = waitFor<{ sessionId: string }>(handlerB, "conversation-access-denied");
  handlerB.connect();
  assert.deepEqual(await reconnectDenied, { sessionId });
  await expectNoEvent(handlerB, "message.update");
});
