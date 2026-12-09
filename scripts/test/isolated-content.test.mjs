import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { z } from "zod";

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  runInNewContext(output, {
    module: moduleObject, exports: moduleObject.exports, process, console, setTimeout, Error, global: {},
    require(name) {
      if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  });
  return moduleObject.exports;
}

const runtime = load("src/lib/runtime-mode.ts");
const account = "15550000001";
const contact = "15550000002@s.whatsapp.net";
function transactionalSessionStore(getAuthCount, commit) {
  return {
    async $transaction(action) {
      let pending;
      const result = await action({
        session: { create: async ({ data }) => { pending = data; return data; } },
        authState: { count: getAuthCount },
      });
      commit(pending);
      return result;
    },
  };
}
const envNames = ["NODE_ENV", "WA_AKG_TEST_MODE", "WA_AKG_ISOLATED_DEV_MODE",
  "WA_AKG_TF02_ACCOUNT_PHONE", "WA_AKG_TF02_CONTACT_PHONE"];
async function isolated(action) {
  const previous = new Map(envNames.map(name => [name, process.env[name]]));
  Object.assign(process.env, {
    NODE_ENV: "development", WA_AKG_TEST_MODE: "false", WA_AKG_ISOLATED_DEV_MODE: "true",
    WA_AKG_TF02_ACCOUNT_PHONE: account, WA_AKG_TF02_CONTACT_PHONE: "15550000002",
  });
  try { await action(); } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

test("isolated identity and content fail closed for alternate JIDs and metadata", async () => {
  await isolated(() => {
    assert.equal(runtime.isIsolatedDevAccount(`${account}:7@s.whatsapp.net`), true);
    for (const id of [`${account}@lid`, `${account}@s.whatsapp.net@other`, "15559999999@s.whatsapp.net"]) {
      assert.equal(runtime.isIsolatedDevAccount(id), false);
    }
    assert.equal(runtime.isIsolatedDevDirectKey({ remoteJid: contact }), true);
    for (const key of [
      { remoteJid: "123@lid", remoteJidAlt: contact },
      { remoteJid: contact, remoteJidAlt: "123@lid" },
      { remoteJid: contact, participant: contact },
      { remoteJid: "status@broadcast" },
    ]) assert.equal(runtime.isIsolatedDevDirectKey(key), false);
    const check = (jid, content, options, connected = true, user = `${account}@s.whatsapp.net`) =>
      runtime.assertIsolatedDevContent(jid, content, options, connected, user);
    assert.doesNotThrow(() => check(contact, { text: "hello" }, { messageId: "id" }));
    for (const args of [
      [contact, { text: "hello", mentions: [contact] }, {}],
      [contact, { text: "hello" }, { quoted: { key: {} } }],
      [contact, { image: Buffer.from("x") }, {}],
      ["15559999999@s.whatsapp.net", { text: "hello" }, {}],
      [contact, { text: "hello" }, {}, false],
      [contact, { text: "hello" }, {}, true, "15559999999@s.whatsapp.net"],
    ]) assert.throws(() => check(...args), /ISOLATED_DEV_CONTENT_BLOCKED/);
    process.env.WA_AKG_TF02_CONTACT_PHONE = account;
    assert.throws(() => check(contact, { text: "hello" }, {}), /ISOLATED_DEV_CONTENT_BLOCKED/);
  });
});

test("socket guard rechecks after queue and blocks direct relay", async () => {
  await isolated(async () => {
    const events = {};
    let release;
    let enqueue = () => Promise.resolve();
    let sent = 0;
    let relayed = 0;
    const socket = {
      user: { id: `${account}@s.whatsapp.net` },
      ev: { on: (name, callback) => { events[name] = callback; } },
      sendMessage: async () => { sent++; return { key: { id: "fake" } }; },
      relayMessage: async () => { relayed++; },
      end() {},
    };
    const logger = { info() {}, warn() {}, error() {}, success() {} };
    const deps = {
      "@whiskeysockets/baileys": { default: () => socket, fetchLatestBaileysVersion: async () => ({ version: [] }), makeCacheableSignalKeyStore: value => value, DisconnectReason: {} },
      "@/lib/prisma": { prisma: { session: { findUnique: async () => ({ id: "fake", config: {} }), update: async () => {} } } },
      "./auth/usePrismaAuthState": { createPrismaAuthState: async () => ({ state: { creds: {}, keys: {} }, saveCreds() {} }), observeCredentialsUpdate: () => () => {} },
      "socket.io": {}, pino: { default: () => ({}) },
      "./store": { bindSessionStore() {} }, "./store/groups": {}, "./store/contacts": {}, "./store/ppguard": {},
      "./antispam": { antispam: { enqueue: (...args) => enqueue(...args) } },
      "@/lib/logger": { logger },
      // The production startup interlock remains intact; bypass it only in this fake socket harness.
      "@/lib/runtime-mode": { ...runtime, assertOperationalMode() {} },
    };
    const { WhatsAppInstance } = load("src/modules/whatsapp/instance.ts", deps);
    const instance = new WhatsAppInstance("synthetic-session", "owner", { to: () => ({ emit() {} }) });
    await instance.init();
    await events["connection.update"]({ connection: "open" });
    await socket.sendMessage(contact, { text: "ok" });
    assert.equal(sent, 1);
    await assert.rejects(socket.relayMessage(contact, {}), /ISOLATED_DEV_RELAY_BLOCKED/);
    assert.equal(relayed, 0);
    enqueue = () => new Promise(resolve => { release = resolve; });
    const pending = socket.sendMessage(contact, { text: "wait" });
    instance.status = "DISCONNECTED";
    release();
    await assert.rejects(pending, /ISOLATED_DEV_CONTENT_BLOCKED/);
    assert.equal(sent, 1);
    instance.status = "CONNECTED";
    const pendingReplacement = socket.sendMessage(contact, { text: "wait" });
    instance.socket = { user: socket.user };
    release();
    await assert.rejects(pendingReplacement, /ISOLATED_DEV_CONTENT_BLOCKED/);
    assert.equal(sent, 1);
  });
});

test("isolated session registration uses the authenticated owner and never opens a socket", async () => {
  await isolated(async () => {
    let created;
    let sockets = 0;
    let existingAuthStates = 0;
    let authorized = true;
    const managerModule = load("src/modules/whatsapp/manager.ts", {
      "@/lib/prisma": { prisma: transactionalSessionStore(async () => existingAuthStates, data => { created = data; }) },
      "./instance": { WhatsAppInstance: class { constructor() { sockets++; } } },
      "socket.io": {},
      "@/lib/logger": { logger: { info() {}, warn() {}, error() {}, success() {} } },
      "@/lib/runtime-mode": runtime,
    });
    const manager = managerModule.WhatsAppManager.getInstance();
    manager.setup({});
    const route = load("src/app/api/sessions/route.ts", {
      "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status || 200 }) } },
      "@/modules/whatsapp/manager": { waManager: manager },
      "@/lib/prisma": { prisma: {} },
      "@/lib/api-auth": { getAuthenticatedUser: async () => authorized ? { id: "owner", role: "OWNER" } : null },
      "@/lib/runtime-mode": runtime,
    });
    const request = { json: async () => ({ name: "Clinic", sessionId: "clinic", userId: "other" }) };
    const response = await route.POST(request);
    assert.equal(response.status, 200);
    assert.equal(created.userId, "owner");
    assert.equal(created.status, "STOPPED");
    assert.equal(sockets, 0);
    created = null;
    existingAuthStates = 1;
    assert.equal((await route.POST(request)).status, 409);
    assert.equal(created, null);
    assert.equal(sockets, 0);
    authorized = false;
    assert.equal((await route.POST(request)).status, 401);
    assert.equal(created, null);
    assert.equal(sockets, 0);
  });
});

test("normal session management rejects orphaned credentials and never autoloads stopped sessions", async () => {
  await isolated(async () => {
    process.env.WA_AKG_ISOLATED_DEV_MODE = "false";
    let created = 0;
    let started = 0;
    const sessions = [
      { sessionId: "stopped", userId: "owner", status: "STOPPED" },
      { sessionId: "connected", userId: "owner", status: "CONNECTED" },
    ];
    const managerModule = load("src/modules/whatsapp/manager.ts", {
      "@/lib/prisma": { prisma: {
        ...transactionalSessionStore(async () => 1, () => { created++; }),
        session: {
          findMany: async ({ where }) => sessions.filter(session => !where.status.notIn.includes(session.status)),
        },
        authState: { count: async () => 1 },
      } },
      "./instance": { WhatsAppInstance: class { async init() { started++; } } },
      "socket.io": {},
      "@/lib/logger": { logger: { info() {}, warn() {}, error() {}, success() {} } },
      "@/lib/runtime-mode": runtime,
    });
    const manager = managerModule.WhatsAppManager.getInstance();
    manager.setup({});
    await assert.rejects(manager.createSession("owner", "old credentials", "orphan"), /SESSION_AUTH_STATE_EXISTS/);
    assert.equal(created, 0);
    await manager.loadSessions();
    assert.equal(started, 1);
    assert.equal(manager.getInstance("stopped"), undefined);
  });
});

test("isolated session details and settings remain available without a socket", async () => {
  await isolated(async () => {
    let updated = null;
    const dependencies = {
      "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status || 200 }) } },
      "@/modules/whatsapp/manager": { waManager: { getInstance: () => undefined } },
      "@/lib/prisma": { prisma: { session: {
        findUnique: async () => ({ sessionId: "clinic", status: "STOPPED", config: {} }),
        update: async ({ data }) => { updated = data.config; return { config: updated }; },
      } } },
      "@/lib/api-auth": {
        getAuthenticatedUser: async () => ({ id: "owner", role: "OWNER" }),
        canAccessSession: async () => true,
        isSessionOwner: async () => true,
      },
      "@/lib/session-privacy": { redactSharedSession: session => session },
      "@/lib/session-deletion": {},
      "@/lib/runtime-mode": runtime,
    };
    const params = { params: Promise.resolve({ sessionId: "clinic" }) };
    const details = load("src/app/api/sessions/[sessionId]/route.ts", dependencies);
    const response = await details.GET({}, params);
    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, "STOPPED");
    assert.equal(response.body.data.hasInstance, false);
    const settings = load("src/app/api/sessions/[sessionId]/settings/route.ts", dependencies);
    const saved = await settings.PATCH({ json: async () => ({ config: { label: "clinic" } }) }, params);
    assert.equal(saved.status, 200);
    assert.equal(updated.label, "clinic");
  });
});

test("stopping an isolated session reconciles stale status without touching AuthState", async () => {
  await isolated(async () => {
    let updateResult = 1;
    const calls = [];
    const managerModule = load("src/modules/whatsapp/manager.ts", {
      "@/lib/prisma": { prisma: { session: {
        findUnique: async () => ({ id: "generation", status: "CONNECTED" }),
        updateMany: async args => { calls.push(args); return { count: updateResult }; },
      } } },
      "./instance": {},
      "socket.io": {},
      "@/lib/logger": { logger: { info() {}, warn() {}, error() {}, success() {} } },
      "@/lib/runtime-mode": runtime,
    });
    const manager = managerModule.WhatsAppManager.getInstance();
    manager.setup({ to: () => ({ emit: (...args) => calls.push(args) }) });
    await manager.stopSession("clinic");
    assert.equal(calls[0].where.id, "generation");
    assert.equal(calls[0].where.sessionId, "clinic");
    assert.equal(calls[0].data.status, "STOPPED");
    assert.equal(calls[0].data.qr, null);
    assert.equal(calls[1][0], "connection.update");
    updateResult = 0;
    await assert.rejects(manager.stopSession("clinic"), /Session changed while stopping/);
    assert.equal(calls.length, 3);
  });
});

test("isolated inbound ignores third parties, LID, quotes and mentions before persistence and AI", async () => {
    await isolated(async () => {
      const calls = [];
      const listeners = {};
      let connected = true;
      const logger = { info() {}, warn() {}, error() {}, debug() {}, success() {} };
      const store = load("src/modules/whatsapp/store/index.ts", {
        "socket.io": {},
        "@/lib/prisma": { prisma: { session: {}, botConfig: {}, message: {}, contact: {} } },
        "@whiskeysockets/baileys": { normalizeMessageContent: value => value },
        "@/lib/webhook": { downloadAndSaveMedia: async () => null },
        "../bot/command-handler": { setSessionStartTime() {} },
        "../ai/runtime": { handlePersistedResponse: async (_sock, _id, msg) => calls.push(`ai:${msg.key.id}`) },
        "../ai/attendance-runtime-service": { attendanceService: { getAssignedHandler: async () => ({ ok: true, value: null }) } },
        "@/lib/jid-utils": { normalizeJid: value => value, isLidJid: () => false, resolveToPhoneJid: async value => value },
        "@/lib/attendance-socket": { emitConversationMessageUpdates: async () => {} },
        "@/lib/logger": { logger },
        "@/lib/runtime-mode": runtime,
      });

      await test("isolated AI requires explicit runtime switch and exact session allowlist", async () => {
        await isolated(async () => {
          const saved = process.env.WHATSAPP_AI_ENABLED;
          const savedInternal = process.env.INTERNAL_AI_ENABLED;
          process.env.WHATSAPP_AI_ENABLED = "false";
          delete process.env.INTERNAL_AI_ENABLED;
          try {
            let config = { aiWhatsapp: { enabled: true, testOnly: true, allowedJids: [contact], humanChats: [] } };
            let enabled;
            let observed;
            let connected = true;
            let aiCalls = 0;
            const journal = { read: async () => null };
            const botConfig = { enabled: false };
            const session = () => ({ id: "fake", userId: "owner", status: "CONNECTED", config, botConfig });
            const loaded = load("src/modules/whatsapp/ai/runtime.ts", {
              zod: { z },
              "@/lib/prisma": { prisma: {
                session: { findUnique: async () => session() },
                message: { findUnique: async () => ({ id: "m", remoteJid: contact, senderJid: contact, fromMe: false, content: "hello", timestamp: new Date() }) },
              } },
              "@/lib/llm/attend": { attend: async () => { aiCalls++; return { message: { content: "ok" } }; } },
              "@/lib/llm/service": { getLlmStatus: () => ({ configured: true, persistentHistory: true }) },
              "@/lib/logger": { logger: { info() {}, warn() {}, error() {} } },
              "@/lib/webhook": { onMessageSent() {} },
              "../bot/command-handler": { commandData: {}, handleBotCommand: async () => { throw new Error("unexpected command"); } },
              "../store/autoreply": { autoReplyData: {}, handleAutoReply: async () => { throw new Error("unexpected auto-reply"); } },
              "./coordinator": { coordinateResponse: async (_message, deps) => {
                enabled = deps.enabled();
                observed = await deps.settings();
                await deps.command(() => {});
                assert.equal(await deps.autoReply(() => {}), false);
                connected = false;
                await assert.rejects(deps.generate({}), /ISOLATED_DEV_CONTENT_BLOCKED/);
              } },
              "./journal": { createResponseJournal: () => journal },
              "./synthetic-attendance-journal": {},
              "./attendance-runtime-service": { attendanceService: {}, requireAttendanceHistoryProvider() {} },
              "./attendance-read-gate": {},
              "@/lib/attendance-socket": {},
              "@/lib/runtime-mode": runtime,
            });

            await test("new isolated session stores only the authorized AI contact", async () => {
              await isolated(async () => {
                let created;
                let existingAuthStates = 0;
                const managerModule = load("src/modules/whatsapp/manager.ts", {
                  "@/lib/prisma": { prisma: transactionalSessionStore(async () => existingAuthStates, data => { created = data; }) },
                  "./instance": {}, "socket.io": {},
                  "@/lib/logger": { logger: { info() {}, warn() {}, error() {}, success() {} } },
                  "@/lib/runtime-mode": runtime,
                });
                const manager = managerModule.WhatsAppManager.getInstance();
                manager.setup({});
                await manager.createSession("owner", "synthetic");
                assert.equal(created.status, "STOPPED");
                assert.equal(created.config.aiWhatsapp.enabled, true);
                assert.equal(created.config.aiWhatsapp.testOnly, true);
                assert.deepEqual(Array.from(created.config.aiWhatsapp.allowedJids), [contact]);
                assert.equal(created.botConfig.create.enabled, false);
                process.env.WA_AKG_TF02_CONTACT_PHONE = account;
                created = null;
                await manager.createSession("owner", "without-recipient");
                assert.equal(created.status, "STOPPED");
                assert.equal(created.config.aiWhatsapp.enabled, false);
                assert.deepEqual(Array.from(created.config.aiWhatsapp.allowedJids), []);
                assert.equal(created.botConfig.create.enabled, false);
                created = null;
                existingAuthStates = 1;
                await assert.rejects(manager.createSession("owner", "existing-auth", "used-id"), /SESSION_AUTH_STATE_EXISTS/);
                assert.equal(created, null);
              });
            });
            const socket = { user: { id: `${account}@s.whatsapp.net` } };
            const message = { key: { id: "m", remoteJid: contact, fromMe: false } };
            const run = () => loaded.handlePersistedResponse(socket, "user-created", message, true, null, {}, () => connected);
            await run();
            assert.equal(enabled, false);
            assert.equal(observed.enabled, true);
            assert.deepEqual(Array.from(observed.allowedJids), [contact]);
            assert.equal(aiCalls, 0);
            process.env.WHATSAPP_AI_ENABLED = "true";
            connected = true;
            config = { aiWhatsapp: { enabled: true, testOnly: true, allowedJids: [contact, "third"], humanChats: [] } };
            await run();
            assert.equal(enabled, true);
            assert.equal(observed.enabled, false);
          } finally {
            if (saved === undefined) delete process.env.WHATSAPP_AI_ENABLED; else process.env.WHATSAPP_AI_ENABLED = saved;
            if (savedInternal === undefined) delete process.env.INTERNAL_AI_ENABLED; else process.env.INTERNAL_AI_ENABLED = savedInternal;
          }
        });
      });
      const socket = { user: { id: `${account}@s.whatsapp.net` }, ev: { on: (name, fn) => { listeners[name] = fn; } } };
      const database = {
        findSessionId: async () => ({ id: "fake" }), findBotConfig: async () => ({}), findMessage: async () => null,
        createMessage: async ({ data }) => { calls.push(`persist:${data.keyId}`); return { ...data, id: "fake" }; },
        upsertContact: async () => {},
      };
      store.bindSessionStore(socket, "fake", null, { database }, () => connected);
      await new Promise(resolve => setImmediate(resolve));
      const message = (id, remoteJid, content, extra = {}) => ({
        key: { id, remoteJid, fromMe: false, ...extra }, message: content,
      });
      const messages = [
        message("ok", contact, { conversation: "hello" }),
        message("third", "15559999999@s.whatsapp.net", { conversation: "x" }),
        message("lid", "123@lid", { conversation: "x" }, { remoteJidAlt: contact }),
        message("quote", contact, { extendedTextMessage: { text: "x", contextInfo: { quotedMessage: { conversation: "x" } } } }),
        message("mention", contact, { extendedTextMessage: { text: "x", contextInfo: { mentionedJid: ["15559999999@s.whatsapp.net"] } } }),
      ];
      await listeners["messages.upsert"]({ type: "notify", messages });
      assert.deepEqual(calls, ["persist:ok", "ai:ok"]);
      connected = false;
      await listeners["messages.upsert"]({ type: "notify", messages });
      assert.deepEqual(calls, ["persist:ok", "ai:ok"]);
  });
});
