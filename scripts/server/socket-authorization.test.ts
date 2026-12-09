import { test } from "node:test";
import assert from "node:assert/strict";
import type { Server, Socket } from "socket.io";
import {
  revokeUserSockets,
  setupSocket,
  type SocketSetupDependencies,
} from "../../src/server/socket";

type Listener = (value?: unknown, acknowledge?: unknown) => void | Promise<void>;

test("socket authorization refreshes current roles and disconnects deleted users", async () => {
  const users = new Map([
    ["former-admin", { id: "former-admin", role: "SUPERADMIN" }],
  ]);
  const listeners = new Map<string, Listener>();
  const denied: string[] = [];
  const joined: string[] = [];
  let disconnected = false;
  let middleware: ((socket: Socket, next: (error?: Error) => void) => void) | undefined;
  let connection: ((socket: Socket) => void) | undefined;

  const dependencies: SocketSetupDependencies = {
    async authenticate() {
      return users.get("former-admin") ?? null;
    },
    async isSessionOwner(user) {
      return user.role === "SUPERADMIN";
    },
    async getAttendance() {
      return { ok: false };
    },
  };

  const fakeIo = {
    use(handler: typeof middleware) {
      middleware = handler;
    },
    on(event: string, handler: typeof connection) {
      if (event === "connection") connection = handler;
    },
  } as unknown as Server;
  setupSocket(fakeIo, dependencies);

  const fakeSocket = {
    id: "socket-1",
    request: { headers: {} },
    data: {} as Record<string, unknown>,
    on(event: string, handler: Listener) {
      listeners.set(event, handler);
    },
    async join(room: string) {
      joined.push(room);
    },
    async leave() {},
    emit(event: string) {
      denied.push(event);
    },
    disconnect() {
      disconnected = true;
    },
  } as unknown as Socket;

  assert.ok(middleware);
  await new Promise<void>((resolve, reject) => {
    middleware!(fakeSocket, error => error ? reject(error) : resolve());
  });
  assert.ok(connection);
  connection!(fakeSocket);

  const acknowledgements: unknown[] = [];
  const acknowledge = (result: unknown) => acknowledgements.push(result);
  await listeners.get("join-session")?.("protected-session", acknowledge);
  assert.ok(joined.includes("protected-session"), "the current SUPERADMIN can join the protected room");
  assert.deepEqual(acknowledgements, [{ ok: true }], "joining is acknowledged after authorization");

  users.set("former-admin", { id: "former-admin", role: "OWNER" });
  await listeners.get("join-session")?.("protected-session", acknowledge);
  assert.ok(denied.includes("session-access-denied"), "the demoted socket no longer uses its stale SUPERADMIN role");
  assert.equal(acknowledgements.length, 1, "denied access is not acknowledged as a successful join");

  users.delete("former-admin");
  await listeners.get("join-session")?.("protected-session");
  assert.equal(disconnected, true, "the socket is disconnected when its user no longer exists");
});

test("user socket revocation disconnects all local sockets in that user's room", async () => {
  const calls: Array<{ room: string; close: boolean }> = [];
  const fakeIo = {
    in(room: string) {
      return {
        disconnectSockets(close: boolean) {
          calls.push({ room, close });
        },
      };
    },
  } as unknown as Server;

  await revokeUserSockets(fakeIo, "user-42");
  await revokeUserSockets(undefined, "user-42");
  assert.deepEqual(calls, [{ room: "user:user-42", close: true }]);
});
