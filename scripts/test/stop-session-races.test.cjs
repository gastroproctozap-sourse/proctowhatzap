/* eslint-disable @typescript-eslint/no-require-imports -- isolate all I/O before loading the real lifecycle classes. */
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

let row;
let findGate;
let authGate;
let versionGate;
let syncGate;
let updateGate;
let stages;
let sockets;
let events;
let writes;
const prisma = {
  session: {
    findUnique: async () => {
      stages.push("find");
      if (findGate) await findGate.promise;
      return row && { ...row };
    },
    updateMany: async ({ where, data }) => {
      writes.push({ where, data });
      if (updateGate) await updateGate.promise;
      if (!row || row.id !== where.id || row.sessionId !== where.sessionId) return { count: 0 };
      if (where.status?.notIn?.includes(row.status)) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  },
};
const io = { to: () => ({ emit: (_name, value) => events.push(value) }) };
const mode = {
  assertOperationalMode() {}, assertControlledWhatsAppTestRecipient() {}, assertIsolatedDevContent() {},
  isControlledTestMode: () => false, isIsolatedDevMode: () => false,
  isControlledWhatsAppTestSession: () => false, isControlledWhatsAppTestStartSession: () => false,
  isControlledWhatsAppTestAccount: () => false, isIsolatedDevAccount: () => false,
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/prisma") return { prisma };
  if (request === "@/lib/runtime-mode") return mode;
  if (request === "@/lib/logger") return { logger: { info() {}, warn() {}, error() {}, success() {} } };
  if (request === "pino") return () => ({});
  if (request === "@whiskeysockets/baileys") return {
    __esModule: true,
    default: () => {
      const socket = {
        ev: new EventEmitter(), sendMessage: async () => {},
        end() { this.ended = true; this.ev.emit("connection.update", { connection: "close" }); },
      };
      sockets.push(socket);
      return socket;
    },
    DisconnectReason: { loggedOut: 401 },
    fetchLatestBaileysVersion: async () => {
      stages.push("version");
      if (versionGate) await versionGate.promise;
      return { version: [1, 0, 0] };
    },
    makeCacheableSignalKeyStore: keys => keys,
  };
  if (request === "./auth/usePrismaAuthState") return {
    createPrismaAuthState: async () => {
      stages.push("auth");
      if (authGate) await authGate.promise;
      return { state: { creds: {}, keys: {} }, saveCreds: async () => {} };
    },
    observeCredentialsUpdate: () => () => {},
    markSessionLoggedOut: async () => { throw new Error("unexpected logout"); },
  };
  if (request === "./store") return { bindSessionStore() {} };
  if (request === "./store/groups") return { syncGroups: async () => { if (syncGate) await syncGate.promise; } };
  if (request === "./store/contacts") return { bindContactSync() {} };
  if (request === "./store/ppguard") return { bindPpGuard() {} };
  if (request === "./antispam") return { antispam: { enqueue: async () => {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { WhatsAppInstance } = require("../../src/modules/whatsapp/instance.ts");
const { WhatsAppManager } = require("../../src/modules/whatsapp/manager.ts");
Module._load = originalLoad;

beforeEach(() => {
  row = { id: "generation-1", sessionId: "session", userId: "owner", status: "STOPPED" };
  findGate = authGate = versionGate = syncGate = updateGate = null;
  stages = [];
  sockets = [];
  events = [];
  writes = [];
});

for (const stage of ["find", "auth", "version"]) {
  test(`shutdown cancels init suspended at ${stage}, even if stopped flag is reset`, async () => {
    const gate = deferred();
    if (stage === "find") findGate = gate;
    if (stage === "auth") authGate = gate;
    if (stage === "version") versionGate = gate;
    const instance = new WhatsAppInstance("session", "owner", io);
    const init = instance.init();
    // Let init reach the selected await.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.ok(stages.includes(stage), `init reached ${stage}`);
    await instance.shutdown();
    instance.isStopped = false;
    gate.resolve();
    await init;
    assert.equal(sockets.length, 0);
    assert.equal(instance.socket, null);
  });
}

test("concurrent init calls share one socket and stop ends it", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  versionGate = deferred();
  const first = instance.init();
  const second = instance.init();
  versionGate.resolve();
  await Promise.all([first, second]);
  assert.equal(sockets.length, 1);
  await instance.shutdown();
  assert.equal(sockets[0].ended, true);
});

test("old socket close after shutdown cannot affect a replacement generation or emit status", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  await instance.init();
  const old = sockets[0];
  await instance.shutdown();
  row = { ...row, id: "generation-2", status: "CONNECTED" };
  old.ev.emit("connection.update", { connection: "close" });
  await Promise.resolve();
  assert.equal(row.status, "CONNECTED");
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
  assert.equal(old.ended, true);
});

test("a callback waiting on the generation lookup is invalidated by shutdown", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  await instance.init();
  findGate = deferred();
  sockets[0].ev.emit("connection.update", { connection: "close" });
  const stopping = instance.shutdown();
  row = { ...row, id: "generation-2", status: "CONNECTED" };
  findGate.resolve();
  await stopping;
  assert.equal(row.status, "CONNECTED");
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
});

test("close from an old generation is ignored even before shutdown", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  await instance.init();
  row = { ...row, id: "generation-2", status: "CONNECTED" };
  sockets[0].ev.emit("connection.update", { connection: "close" });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(row.status, "CONNECTED");
  assert.deepEqual(writes, []);
  assert.deepEqual(events, []);
  await instance.shutdown();
});

test("shutdown waits for in-flight open callback and prevents its post-sync status write", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  await instance.init();
  syncGate = deferred();
  sockets[0].ev.emit("connection.update", { connection: "open" });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const stopping = instance.shutdown();
  syncGate.resolve();
  await stopping;
  assert.deepEqual(writes, []);
  assert.equal(instance.socket, null);
});

test("stop cancels start waiting for session lookup; a later start can proceed", async () => {
  const manager = new WhatsAppManager();
  manager.setup(io);
  findGate = deferred();
  const start = manager.startSession("session");
  const stop = manager.stopSession("session");
  findGate.resolve();
  await Promise.all([start, stop]);
  assert.equal(sockets.length, 0);
  findGate = null;
  await manager.startSession("session");
  assert.equal(sockets.length, 1);
  await manager.stopSession("session");
  assert.equal(sockets[0].ended, true);
});

test("normal open still updates the current generation", async () => {
  const instance = new WhatsAppInstance("session", "owner", io);
  await instance.init();
  sockets[0].ev.emit("connection.update", { connection: "open" });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(row.status, "CONNECTED");
  assert.deepEqual(writes[0].where, { id: "generation-1", sessionId: "session" });
  await instance.shutdown();
});

test("restart waits for an in-flight close update and stop to finish", async () => {
  const manager = new WhatsAppManager();
  manager.setup(io);
  await manager.startSession("session");
  updateGate = deferred();
  sockets[0].ev.emit("connection.update", { connection: "close" });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(writes.length, 1);
  const stopping = manager.stopSession("session");
  const starting = manager.startSession("session");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(sockets.length, 1);
  updateGate.resolve();
  await Promise.all([stopping, starting]);
  assert.equal(sockets.length, 2);
  assert.equal(sockets[0].ended, true);
  await manager.stopSession("session");
});
