import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { z } from "zod";
import { runInNewContext } from "node:vm";

async function withTestMode(value, action) {
  const previous = process.env.WA_AKG_TEST_MODE;
  if (value === undefined) delete process.env.WA_AKG_TEST_MODE;
  else process.env.WA_AKG_TEST_MODE = value;
  try {
    return await action();
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_TEST_MODE;
    else process.env.WA_AKG_TEST_MODE = previous;
  }
}

function loadTypeScriptModule(relativePath, dependencies, globals = {}) {
  const file = new URL(`../../${relativePath}`, import.meta.url);
  const source = readFileSync(file, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  runInNewContext(compiled, {
    module: moduleObject,
    exports: moduleObject.exports,
    require(name) {
      if (!Object.hasOwn(dependencies, name)) {
        throw new Error(`Unexpected dependency ${name} in ${relativePath}`);
      }
      return dependencies[name];
    },
    process,
    Error,
    global: globals.global || {},
    setInterval: globals.setInterval || setInterval,
    console: globals.console || console,
  }, { filename: file.pathname });
  return moduleObject.exports;
}

const runtimeMode = loadTypeScriptModule("src/lib/runtime-mode.ts", {});
const {
  assertControlledWhatsAppTestRecipient,
  assertOperationalMode,
  controlledWhatsAppTestContactJid,
  isControlledTestMode,
  isIsolatedDevMode,
  isControlledWhatsAppTestAccount,
  isControlledWhatsAppTestMode,
  isControlledWhatsAppTestSession,
  isControlledWhatsAppTestStartSession,
  isScheduledSendingEnabled,
  isTf02TestSessionId,
  runOutsideControlledMode,
  TF02_FRESH_TEST_SESSION_ID,
  TF02_SECOND_FRESH_TEST_SESSION_ID,
  TF02_TEST_SESSION_ID,
} = runtimeMode;

async function withTf02TestMode(action) {
  const names = [
    "WA_AKG_TEST_MODE",
    "WA_AKG_TF02_WHATSAPP_ENABLED",
    "WA_AKG_TF02_ACCOUNT_PHONE",
    "WA_AKG_TF02_CONTACT_PHONE",
    "NODE_ENV",
  ];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  process.env.WA_AKG_TEST_MODE = "true";
  process.env.WA_AKG_TF02_WHATSAPP_ENABLED = "true";
  process.env.WA_AKG_TF02_ACCOUNT_PHONE = "15550000001";
  process.env.WA_AKG_TF02_CONTACT_PHONE = "15550000002";
  process.env.NODE_ENV = "test";
  try {
    return await action();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("TF-02 automatic AI override is limited to the approved fresh session and configured provider", async () => {
  const previousWhatsAppAi = process.env.WHATSAPP_AI_ENABLED;
  const previousInternalAi = process.env.INTERNAL_AI_ENABLED;
  process.env.WHATSAPP_AI_ENABLED = "false";
  process.env.INTERNAL_AI_ENABLED = "true";
  try {
    await withTf02TestMode(async () => {
      const state = {
        llmConfigured: true,
        enabled: null,
        settings: null,
        jid: controlledWhatsAppTestContactJid(TF02_SECOND_FRESH_TEST_SESSION_ID),
      };
      const journal = { read: async () => null };
      const loaded = loadTypeScriptModule("src/modules/whatsapp/ai/runtime.ts", {
        zod: { z },
        "fs/promises": { readFile: async () => Buffer.from("logo") },
        path: { join: (...parts) => parts.join("/") },
        "@/lib/prisma": {
          prisma: {
            session: { findUnique: async () => ({ id: "session-db", userId: "owner", status: "CONNECTED", config: {}, botConfig: { enabled: false } }) },
            message: { findUnique: async () => ({ id: "message-db", remoteJid: state.jid, content: "synthetic input", fromMe: false, senderJid: state.jid, timestamp: new Date() }) },
          },
        },
        "@/lib/llm/attend": { attend: async () => ({ message: { content: "" } }) },
        "@/lib/llm/service": { getLlmStatus: () => ({ configured: state.llmConfigured, persistentHistory: state.llmConfigured }) },
        "@/lib/logger": { logger: { info() {}, warn() {}, error() {} } },
        "@/lib/webhook": { onMessageSent() {} },
        "../bot/command-handler": { commandData: {}, handleBotCommand: async () => {} },
        "../store/autoreply": { autoReplyData: {}, handleAutoReply: async () => false },
        "./coordinator": {
          coordinateResponse: async (_message, dependencies) => {
            state.enabled = dependencies.enabled();
            state.settings = await dependencies.settings();
            return "manual_required";
          },
        },
        "./journal": { createResponseJournal: () => journal, ResponseJournal: class {} },
        "./synthetic-attendance-journal": { createControlledWhatsAppTestJournal: async () => journal },
        "./attendance-runtime-service": { attendanceService: {}, requireAttendanceHistoryProvider() {} },
        "./attendance-read-gate": { attendanceBlocksAutomation: async () => false },
        "@/lib/attendance-socket": { emitConversationMessageUpdates() {}, emitHumanReferralUpdate() {} },
        "@/lib/runtime-mode": runtimeMode,
      });
      const socket = { user: { id: "15550000001@s.whatsapp.net" } };
      const message = { key: { id: "synthetic-message", remoteJid: state.jid, fromMe: false } };

      await loaded.handlePersistedResponse(socket, TF02_SECOND_FRESH_TEST_SESSION_ID, message, false);
      assert.equal(state.enabled, null);
      assert.equal(state.settings, null);

      await loaded.handlePersistedResponse(socket, TF02_SECOND_FRESH_TEST_SESSION_ID, message, true);
      assert.equal(state.enabled, true);
      assert.equal(state.settings.enabled, true);
      assert.equal(state.settings.testOnly, true);
      assert.deepEqual(Array.from(state.settings.allowedJids), [state.jid]);
      assert.equal(state.settings.humanChats.length, 0);

      await loaded.handlePersistedResponse(socket, TF02_FRESH_TEST_SESSION_ID, message, true);
      assert.equal(state.enabled, false);

      state.llmConfigured = false;
      await loaded.handlePersistedResponse(socket, TF02_SECOND_FRESH_TEST_SESSION_ID, message, true);
      assert.equal(state.enabled, false);
    });
  } finally {
    if (previousWhatsAppAi === undefined) delete process.env.WHATSAPP_AI_ENABLED;
    else process.env.WHATSAPP_AI_ENABLED = previousWhatsAppAi;
    if (previousInternalAi === undefined) delete process.env.INTERNAL_AI_ENABLED;
    else process.env.INTERNAL_AI_ENABLED = previousInternalAi;
  }
});

function nextServerDependencies(calls) {
  return {
    "next/server": {
      NextResponse: {
        json: (body, options) => ({ body, status: options?.status ?? 200 }),
      },
    },
    "@/lib/runtime-mode": runtimeMode,
    "@/lib/api-auth": {
      getAuthenticatedUser: async () => {
        calls.push("auth");
        return { id: "owner", role: "OWNER", authMethod: "session" };
      },
      getAccessibleSessions: async () => [{ sessionId: "test-session" }],
      isSessionOwner: async () => true,
    },
    "@/lib/prisma": {
      prisma: {
        session: {
          findUnique: async () => {
            calls.push("session-read");
            return { sessionId: "test-session", userId: "owner" };
          },
        },
      },
    },
    "@/modules/whatsapp/manager": {
      waManager: new Proxy({}, {
        get: (_target, method) => async () => {
          calls.push(`manager:${String(method)}`);
        },
      }),
    },
    "@/lib/session-deletion": { canDeleteSession: () => true },
  };
}

function managerDependencies(calls) {
  return {
    "@/lib/prisma": {
      prisma: {
        session: {
          findMany: async () => { calls.push("session.findMany"); return []; },
          findUnique: async () => { calls.push("session.findUnique"); return null; },
          update: async () => { calls.push("session.update"); },
          delete: async () => { calls.push("session.delete"); },
          create: async args => { calls.push(["session.create", args]); return args.data; },
        },
        authState: { count: async () => { calls.push("authState.count"); return 0; } },
      },
    },
    "./instance": {
      WhatsAppInstance: class {
        constructor() { calls.push("instance.construct"); }
        async init() { calls.push("instance.init"); }
        async shutdown() { calls.push("instance.shutdown"); }
      },
    },
    "socket.io": {},
    "@/lib/logger": { logger: { info() {}, warn() {}, error() {}, success() {} } },
  };
}

function instanceDependencies(calls, socket, saveCreds = async () => {}) {
  const baileys = {
    default: options => { calls.push("makeWASocket"); calls.push(["socket-options", options]); return socket; },
    DisconnectReason: { loggedOut: 401 },
    fetchLatestBaileysVersion: async () => {
      calls.push("fetchLatestBaileysVersion");
      return { version: [1, 2, 3] };
    },
    makeCacheableSignalKeyStore: value => value,
  };
  return {
    "@whiskeysockets/baileys": baileys,
    "@/lib/prisma": {
      prisma: {
        session: {
          findUnique: async () => {
            calls.push("session.findUnique");
            return { id: "generation-1", config: {}, botConfig: null };
          },
          update: async () => { calls.push("session.update"); },
        },
      },
    },
    "./auth/usePrismaAuthState": {
      createPrismaAuthState: async () => ({
        state: { creds: {}, keys: {} },
        saveCreds,
      }),
      markSessionLoggedOut: async () => {},
      observeCredentialsUpdate: (persist, onError) => () => { void persist().catch(onError); },
    },
    "socket.io": {},
    pino: { default: () => ({}) },
    "./store": { bindSessionStore() { calls.push("bindSessionStore"); } },
    "./store/groups": { syncGroups: async () => { calls.push("syncGroups"); } },
    "./store/contacts": { bindContactSync() { calls.push("bindContactSync"); } },
    "./store/ppguard": { bindPpGuard() { calls.push("bindPpGuard"); } },
    "./antispam": { antispam: { enqueue: async () => {} } },
    "@/lib/logger": {
      logger: { info() {}, warn() {}, error: (...args) => calls.push(["log-error", ...args]), success() {} },
    },
    "@/lib/runtime-mode": {
      assertOperationalMode,
      isControlledTestMode,
      isIsolatedDevMode,
      isControlledWhatsAppTestStartSession,
    },
  };
}

test("controlled mode skips operational startup hooks and keeps normal mode behavior", async () => {
  await withTestMode("true", async () => {
    assert.equal(isControlledTestMode(), true);
    assert.throws(
      () => assertOperationalMode("start"),
      error => error.message === "CONTROLLED_TEST_MODE:start",
    );
    const calls = [];
    for (const name of ["whatsapp", "scheduler", "heartbeat"]) {
      await runOutsideControlledMode(isControlledTestMode(), () => calls.push(name));
    }
    assert.deepEqual(calls, []);
  });

  test("TF-02 mode permits only the explicitly scoped WhatsApp session, account, recipient, and actions", async () => {
    await withTf02TestMode(async () => {
      const targetJid = "15550000002@s.whatsapp.net";
      assert.equal(isControlledWhatsAppTestMode(), true);
      assert.equal(isTf02TestSessionId(TF02_TEST_SESSION_ID), true);
      assert.equal(isTf02TestSessionId(TF02_FRESH_TEST_SESSION_ID), true);
      assert.equal(isTf02TestSessionId(TF02_SECOND_FRESH_TEST_SESSION_ID), true);
      assert.equal(isTf02TestSessionId("other-session"), false);
      assert.equal(isControlledWhatsAppTestSession(TF02_TEST_SESSION_ID), true);
      assert.equal(isControlledWhatsAppTestSession(TF02_FRESH_TEST_SESSION_ID), true);
      assert.equal(isControlledWhatsAppTestSession(TF02_SECOND_FRESH_TEST_SESSION_ID), true);
      assert.equal(isControlledWhatsAppTestStartSession(TF02_TEST_SESSION_ID), false);
      assert.equal(isControlledWhatsAppTestStartSession(TF02_FRESH_TEST_SESSION_ID), false);
      assert.equal(isControlledWhatsAppTestStartSession(TF02_SECOND_FRESH_TEST_SESSION_ID), true);
      assert.equal(controlledWhatsAppTestContactJid(TF02_TEST_SESSION_ID), targetJid);
      assert.equal(controlledWhatsAppTestContactJid(TF02_FRESH_TEST_SESSION_ID), targetJid);
      assert.equal(controlledWhatsAppTestContactJid(TF02_SECOND_FRESH_TEST_SESSION_ID), targetJid);
      assert.equal(isControlledWhatsAppTestAccount(TF02_TEST_SESSION_ID, "15550000001:4@s.whatsapp.net"), true);
      assert.equal(isControlledWhatsAppTestAccount(TF02_FRESH_TEST_SESSION_ID, "15550000001:4@s.whatsapp.net"), true);
      assert.equal(isControlledWhatsAppTestAccount(TF02_SECOND_FRESH_TEST_SESSION_ID, "15550000001:4@s.whatsapp.net"), true);
      assert.equal(isControlledWhatsAppTestAccount(TF02_TEST_SESSION_ID, "15559999999@s.whatsapp.net"), false);
      assert.throws(() => assertOperationalMode("startWhatsAppSession", TF02_TEST_SESSION_ID), /CONTROLLED_TEST_MODE/);
      assert.throws(() => assertOperationalMode("startWhatsAppSession", TF02_FRESH_TEST_SESSION_ID), /CONTROLLED_TEST_MODE/);
      assert.doesNotThrow(() => assertOperationalMode("startWhatsAppSession", TF02_SECOND_FRESH_TEST_SESSION_ID));
      for (const sessionId of [TF02_TEST_SESSION_ID, TF02_FRESH_TEST_SESSION_ID, TF02_SECOND_FRESH_TEST_SESSION_ID]) {
        assert.doesNotThrow(() => assertOperationalMode("stopWhatsAppSession", sessionId));
      }
      assert.doesNotThrow(() => assertOperationalMode("manual-text-send", TF02_TEST_SESSION_ID));
      assert.doesNotThrow(() => assertOperationalMode("manual-text-send", TF02_FRESH_TEST_SESSION_ID));
      assert.doesNotThrow(() => assertOperationalMode("manual-text-send", TF02_SECOND_FRESH_TEST_SESSION_ID));
      assert.throws(() => assertOperationalMode("restartWhatsAppSession", TF02_TEST_SESSION_ID), /CONTROLLED_TEST_MODE/);
      assert.throws(() => assertOperationalMode("startWhatsAppSession", "operational-session"), /CONTROLLED_TEST_MODE/);
      assert.doesNotThrow(() => assertControlledWhatsAppTestRecipient(TF02_TEST_SESSION_ID, targetJid));
      assert.doesNotThrow(() => assertControlledWhatsAppTestRecipient(TF02_FRESH_TEST_SESSION_ID, targetJid));
      assert.throws(
        () => assertControlledWhatsAppTestRecipient(TF02_TEST_SESSION_ID, "15559999999@s.whatsapp.net"),
        /TF02_TEST_RECIPIENT_BLOCKED/,
      );
    });
  });

  await withTestMode(undefined, async () => {
    assert.equal(isControlledTestMode(), false);
    assert.doesNotThrow(() => assertOperationalMode("startWhatsAppSession", "operational-session"));
    const calls = [];
    await runOutsideControlledMode(isControlledTestMode(), () => calls.push("normal"));
    assert.deepEqual(calls, ["normal"]);
  });

  const bootstrap = readFileSync(
    new URL("../../src/server/index.ts", import.meta.url),
    "utf8",
  );
  assert.match(bootstrap, /const restrictedStartup = testMode \|\| isIsolatedDevMode\(\);/);
  assert.match(bootstrap, /runOutsideControlledMode\(restrictedStartup, async \(\) => \{[\s\S]*waManager\.loadSessions\(\);[\s\S]*initScheduler\(\);/);
  assert.match(bootstrap, /runOutsideControlledMode\(restrictedStartup, \(\) => \{[\s\S]*sendHeartbeat\(\);[\s\S]*setInterval\(sendHeartbeat, 30000\);/);
});

function controlledStoreDependencies(calls) {
  return {
    "socket.io": {},
    "@/lib/prisma": {
      prisma: {
        session: { findUnique: async () => null },
        botConfig: { findUnique: async () => null },
        message: { updateMany: async () => {} },
        contact: { upsert: async () => {} },
      },
    },
    "@whiskeysockets/baileys": {
      normalizeMessageContent: content => content,
    },
    "@/lib/webhook": {
      onMessageReceived: async () => calls.push("webhook:received"),
      onMessageSent: async () => calls.push("webhook:sent"),
      dispatchWebhook: async () => calls.push("webhook:dispatch"),
      downloadAndSaveMedia: async () => null,
    },
    "../bot/command-handler": { setSessionStartTime() {} },
    "../ai/runtime": {
      handlePersistedResponse: async (_socket, _sessionId, message) => {
        calls.push(`ai:${message.key.id}`);
      },
    },
    "../ai/attendance-runtime-service": {
      attendanceService: {
        getAssignedHandler: async () => ({ ok: true, value: null }),
      },
    },
    "@/lib/jid-utils": {
      normalizeJid: jid => jid,
      isLidJid: jid => typeof jid === "string" && jid.endsWith("@lid"),
      resolveToPhoneJid: async (_jid, _sessionDbId, inlineAlt) => inlineAlt,
    },
    "@/lib/attendance-socket": {
      emitConversationMessageUpdates: async (_io, _sessionId, messages) => {
        calls.push(`message-updates:${messages.length}`);
      },
    },
    "@/lib/logger": {
      logger: { info() {}, warn() {}, error: (...args) => calls.push(["log-error", ...args]), debug() {}, success() {} },
    },
    "@/lib/runtime-mode": runtimeMode,
  };
}

test("TF-02 store persists and emits only authorized direct text from the verified account", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const listeners = {};
    const emitted = [];
    const targetJid = controlledWhatsAppTestContactJid(TF02_TEST_SESSION_ID);
    const store = loadTypeScriptModule(
      "src/modules/whatsapp/store/index.ts",
      controlledStoreDependencies(calls),
    );
    const database = {
      findSessionId: async () => ({ id: "database-session" }),
      findBotConfig: async () => ({ autoRead: true }),
      findMessage: async () => null,
      createMessage: async args => {
        calls.push(`persist:${args.data.keyId}:${args.data.remoteJid}`);
        return { ...args.data, id: args.data.keyId };
      },
      upsertContact: async args => calls.push(`contact:${args.create.jid}`),
    };
    const socket = {
      user: { id: "15550000001:4@s.whatsapp.net" },
      ev: { on: (name, listener) => { listeners[name] = listener; } },
      readMessages: async () => calls.push("read"),
    };
    const io = { to: room => ({ emit: (name, payload) => emitted.push({ room, name, payload }) }) };

    store.bindSessionStore(socket, TF02_TEST_SESSION_ID, io, { database });
    await new Promise(resolve => setImmediate(resolve));
    const allowed = {
      key: { id: "allowed-message", remoteJid: targetJid, fromMe: false },
      message: { conversation: "synthetic message" },
      messageTimestamp: 1700000000,
    };
    const allowedLid = {
      key: {
        id: "allowed-lid-message",
        remoteJid: "12345@lid",
        remoteJidAlt: targetJid,
        fromMe: false,
      },
      message: { extendedTextMessage: { text: "synthetic LID message" } },
      messageTimestamp: 1700000001,
    };
    const unapproved = {
      key: { id: "unapproved-message", remoteJid: "15559999999@s.whatsapp.net", fromMe: false },
      message: { conversation: "must be ignored" },
    };
    const group = {
      key: {
        id: "group-message",
        remoteJid: "120363000000000000@g.us",
        remoteJidAlt: targetJid,
        participant: targetJid,
        fromMe: false,
      },
      message: { conversation: "must be ignored" },
    };
    const media = {
      key: { id: "media-message", remoteJid: targetJid, fromMe: false },
      message: { imageMessage: { caption: "must be ignored" } },
    };

    assert.deepEqual(Object.keys(listeners).sort(), ["messages.update", "messages.upsert"]);
    await listeners["messages.upsert"]({
      messages: [allowed, allowedLid, unapproved, group, media],
      type: "notify",
    });

    assert.ok(calls.includes(`persist:allowed-message:${targetJid}`));
    assert.ok(calls.includes(`persist:allowed-lid-message:${targetJid}`));
    assert.equal(calls.some(value => typeof value === "string" && /persist:(unapproved|group|media)-message/.test(value)), false);
    assert.deepEqual(calls.filter(value => typeof value === "string" && value.startsWith("ai:")), [
      "ai:allowed-message",
      "ai:allowed-lid-message",
    ]);
    assert.equal(calls.some(value => typeof value === "string" && value.startsWith("webhook:")), false);
    const upsert = emitted.find(event => event.name === "message.upsert");
    assert.deepEqual(upsert.payload.messages.map(message => message.key.id), [
      "allowed-message",
      "allowed-lid-message",
    ]);
  });
});

test("TF-02 store ignores messages until the approved WhatsApp account is verified", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const listeners = {};
    const targetJid = controlledWhatsAppTestContactJid(TF02_TEST_SESSION_ID);
    const store = loadTypeScriptModule(
      "src/modules/whatsapp/store/index.ts",
      controlledStoreDependencies(calls),
    );
    const socket = {
      user: { id: "15559999999@s.whatsapp.net" },
      ev: { on: (name, listener) => { listeners[name] = listener; } },
    };
    store.bindSessionStore(socket, TF02_TEST_SESSION_ID, null, {
      database: {
        findSessionId: async () => ({ id: "database-session" }),
        findBotConfig: async () => ({ autoRead: false }),
        findMessage: async () => null,
        createMessage: async args => { calls.push(`persist:${args.data.keyId}`); return args.data; },
        upsertContact: async () => {},
      },
    });
    await new Promise(resolve => setImmediate(resolve));
    await listeners["messages.upsert"]({
      messages: [{
        key: { id: "wrong-account-message", remoteJid: targetJid, fromMe: false },
        message: { conversation: "must be ignored" },
      }],
      type: "notify",
    });
    assert.equal(calls.some(value => typeof value === "string" && value.startsWith("persist:")), false);
  });
});

test("TF-02 manual attendance sending is limited to one authenticated text recipient", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    class ManualSendError extends Error {
      constructor(code, message, status) {
        super(message);
        this.code = code;
        this.status = status;
      }
    }
    const sendRuntime = loadTypeScriptModule(
      "src/modules/whatsapp/ai/attendance-send-runtime.ts",
      {
        "./attendance-runtime-service": {
          attendanceService: {},
          requireAttendanceHistoryProvider() {},
        },
        "./attendance-send-guard": {
          authorizeAttendanceSend: async (...args) => {
            calls.push(args);
            return { ok: true, value: { allowed: true } };
          },
        },
        "./attendance-service": {},
        "./manual-send": { ManualSendError },
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const principal = { userId: "staff-a", authMethod: "session" };
    const targetJid = controlledWhatsAppTestContactJid(TF02_TEST_SESSION_ID);
    const result = await sendRuntime.guardAttendanceSend(
      principal,
      TF02_TEST_SESSION_ID,
      [targetJid],
      "request-12345678",
    );
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    for (const [recipientList, authMethod] of [
      [["15559999999@s.whatsapp.net"], "session"],
      [[targetJid, "15559999999@s.whatsapp.net"], "session"],
      [[targetJid], "apiKey"],
    ]) {
      assert.throws(
        () => sendRuntime.guardAttendanceSend(
          { userId: "staff-a", authMethod },
          TF02_TEST_SESSION_ID,
          recipientList,
          "request-12345678",
        ),
        error => error.code === "ATTENDANCE_FORBIDDEN" && error.status === 403,
      );
    }
  });
});

test("TF-02 broadcast endpoint is blocked before parsing or database access", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const dependencies = nextServerDependencies(calls);
    dependencies["zod"] = { z };
    dependencies["@/modules/whatsapp/ai/attendance-send-runtime"] = { guardAttendanceSend() {} };
    dependencies["@whiskeysockets/baileys"] = {};
    dependencies["@/modules/whatsapp/ai/manual-send"] = {
      manualSendFingerprint() {},
      ManualSendError: class ManualSendError extends Error {},
      sendManuallyOnce() {},
    };
    dependencies["socket.io"] = {};
    const route = loadTypeScriptModule(
      "src/app/api/messages/[sessionId]/broadcast/route.ts",
      dependencies,
    );
    const response = await route.POST(
      { json: async () => { calls.push("body-read"); return {}; }, headers: new Headers() },
      { params: Promise.resolve({ sessionId: TF02_TEST_SESSION_ID }) },
    );
    assert.equal(response.status, 503);
    assert.deepEqual(calls, ["auth"]);
  });
});

test("controlled mode rejects operational actions and deletion without touching the database", async () => {
  await withTestMode("true", async () => {
    const calls = [];
    const dependencies = nextServerDependencies(calls);
    const actionRoute = loadTypeScriptModule(
      "src/app/api/sessions/[sessionId]/[action]/route.ts",
      dependencies,
    );
    for (const action of ["start", "restart", "pair", "stop", "logout"]) {
      const response = await actionRoute.POST(
        { json: async () => ({ phoneNumber: "synthetic" }) },
        { params: Promise.resolve({ sessionId: "test-session", action }) },
      );
      assert.equal(response.status, 503);
    }

    const settingsRoute = loadTypeScriptModule(
      "src/app/api/sessions/[sessionId]/settings/route.ts",
      dependencies,
    );
    const deletion = await settingsRoute.DELETE(
      {},
      { params: Promise.resolve({ sessionId: "test-session" }) },
    );
    assert.equal(deletion.status, 503);
    assert.deepEqual(calls, ["auth", "auth", "auth", "auth", "auth"]);
  });
});

test("controlled mode preserves authenticated read-only session listing", async () => {
  await withTestMode("true", async () => {
    const calls = [];
    const sessionsRoute = loadTypeScriptModule(
      "src/app/api/sessions/route.ts",
      nextServerDependencies(calls),
    );
    const response = await sessionsRoute.GET({});
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, [{ sessionId: "test-session" }]);
    assert.deepEqual(calls, ["auth"]);
  });
});

test("isolated connection interlock returns an actionable status without starting a session", async () => {
  const calls = [];
  const dependencies = nextServerDependencies(calls);
  dependencies["@/modules/whatsapp/manager"] = {
    waManager: {
      startSession: async () => { throw new Error("ISOLATED_DEV_MODE_TRANSPORT_NOT_CONTAINED"); },
      restartSession: async () => { throw new Error("ISOLATED_DEV_MODE_CONFIGURATION_INVALID"); },
    },
  };
  const route = loadTypeScriptModule("src/app/api/sessions/[sessionId]/[action]/route.ts", dependencies);
  await withTestMode(undefined, async () => {
    for (const action of ["start", "restart"]) {
      const response = await route.POST(
        { json: async () => ({}) },
        { params: Promise.resolve({ sessionId: "synthetic-session", action }) },
      );
      assert.equal(response.status, 503);
      assert.match(response.body.message, /connection is temporarily blocked/);
    }
  });
});

test("TF-02 action route starts only the approved session and preserves stop for allowlisted sessions", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const dependencies = nextServerDependencies(calls);
    dependencies["@/lib/api-auth"].getAuthenticatedUser = async () => {
      calls.push("auth");
      return { id: "superadmin", role: "SUPERADMIN", authMethod: "session" };
    };
    dependencies["@/modules/whatsapp/manager"] = {
      waManager: {
        startSession: async sessionId => calls.push(`start:${sessionId}`),
        stopSession: async sessionId => calls.push(`stop:${sessionId}`),
      },
    };
    const actionRoute = loadTypeScriptModule(
      "src/app/api/sessions/[sessionId]/[action]/route.ts",
      dependencies,
    );
    for (const sessionId of [
      TF02_TEST_SESSION_ID,
      TF02_FRESH_TEST_SESSION_ID,
      TF02_SECOND_FRESH_TEST_SESSION_ID,
    ]) {
      const response = await actionRoute.POST(
        { json: async () => ({}) },
        { params: Promise.resolve({ sessionId, action: "stop" }) },
      );
      assert.equal(response.status, 200);
    }
    for (const sessionId of [TF02_TEST_SESSION_ID, TF02_FRESH_TEST_SESSION_ID]) {
      const response = await actionRoute.POST(
        { json: async () => ({}) },
        { params: Promise.resolve({ sessionId, action: "start" }) },
      );
      assert.equal(response.status, 503);
    }
    const approvedStart = await actionRoute.POST(
      { json: async () => ({}) },
      { params: Promise.resolve({ sessionId: TF02_SECOND_FRESH_TEST_SESSION_ID, action: "start" }) },
    );
    assert.equal(approvedStart.status, 200);
    for (const action of ["restart", "pair", "logout"]) {
      const response = await actionRoute.POST(
        { json: async () => ({ phoneNumber: "not-used" }) },
        { params: Promise.resolve({ sessionId: TF02_TEST_SESSION_ID, action }) },
      );
      assert.equal(response.status, 503);
    }
    assert.deepEqual(calls, [
      "auth",
      `stop:${TF02_TEST_SESSION_ID}`,
      "auth",
      `stop:${TF02_FRESH_TEST_SESSION_ID}`,
      "auth",
      `stop:${TF02_SECOND_FRESH_TEST_SESSION_ID}`,
      "auth",
      "auth",
      "auth",
      `start:${TF02_SECOND_FRESH_TEST_SESSION_ID}`,
      "auth",
      "auth",
      "auth",
    ]);
  });
});

test("TF-02 creation preserves existing sessions and creates the next fresh allowlisted session", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const dependencies = nextServerDependencies(calls);
    dependencies["@/lib/api-auth"].getAuthenticatedUser = async () => {
      calls.push("auth");
      return { id: "superadmin", role: "SUPERADMIN", authMethod: "session" };
    };
    const sessions = new Map();
    dependencies["@/lib/prisma"].prisma.session.findUnique = async ({ where }) => {
      calls.push(["session-read", where.sessionId]);
      return sessions.get(where.sessionId) || null;
    };
    dependencies["@/modules/whatsapp/manager"] = {
      waManager: {
        createSession: async (...args) => {
          calls.push(["createSession", ...args]);
          return { sessionId: args[2], status: "STOPPED" };
        },
      },
    };
    const sessionsRoute = loadTypeScriptModule(
      "src/app/api/sessions/route.ts",
      dependencies,
    );
    const response = await sessionsRoute.POST(
      { json: async () => ({ name: "untrusted name", sessionId: "untrusted-session" }) },
      {},
    );
    assert.equal(response.status, 200);
    assert.deepEqual(calls, [
      "auth",
      ["session-read", TF02_TEST_SESSION_ID],
      ["session-read", TF02_FRESH_TEST_SESSION_ID],
      ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
      ["createSession", "superadmin", "TF-02 WhatsApp test", TF02_TEST_SESSION_ID],
    ]);

    calls.length = 0;
    sessions.set(TF02_TEST_SESSION_ID, {
      id: "existing-legacy",
      userId: "superadmin",
      name: "TF-02 WhatsApp test",
      sessionId: TF02_TEST_SESSION_ID,
      status: "STOPPED",
    });
    const fresh = await sessionsRoute.POST({ json: async () => ({}) }, {});
    assert.equal(fresh.status, 200);
    assert.deepEqual(calls, [
      "auth",
      ["session-read", TF02_TEST_SESSION_ID],
      ["session-read", TF02_FRESH_TEST_SESSION_ID],
      ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
      ["createSession", "superadmin", "TF-02 WhatsApp test", TF02_FRESH_TEST_SESSION_ID],
    ]);

    calls.length = 0;
    sessions.set(TF02_FRESH_TEST_SESSION_ID, {
      id: "existing-fresh",
      userId: "superadmin",
      name: "TF-02 WhatsApp test (fresh session)",
      sessionId: TF02_FRESH_TEST_SESSION_ID,
      status: "STOPPED",
    });
    const secondFresh = await sessionsRoute.POST({ json: async () => ({}) }, {});
    assert.equal(secondFresh.status, 200);
    assert.equal(secondFresh.body.data.sessionId, TF02_SECOND_FRESH_TEST_SESSION_ID);
    assert.deepEqual(calls, [
      "auth",
      ["session-read", TF02_TEST_SESSION_ID],
      ["session-read", TF02_FRESH_TEST_SESSION_ID],
      ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
      ["createSession", "superadmin", "TF-02 WhatsApp test", TF02_SECOND_FRESH_TEST_SESSION_ID],
    ]);

    calls.length = 0;
    sessions.set(TF02_SECOND_FRESH_TEST_SESSION_ID, {
      id: "existing-second-fresh",
      userId: "superadmin",
      name: "TF-02 WhatsApp test (fresh session 2)",
      sessionId: TF02_SECOND_FRESH_TEST_SESSION_ID,
      status: "STOPPED",
    });
    const existing = await sessionsRoute.POST({ json: async () => ({}) }, {});
    assert.equal(existing.status, 200);
    assert.equal(existing.body.data.sessionId, TF02_SECOND_FRESH_TEST_SESSION_ID);
    assert.deepEqual(calls, [
      "auth",
      ["session-read", TF02_TEST_SESSION_ID],
      ["session-read", TF02_FRESH_TEST_SESSION_ID],
      ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
    ]);

    calls.length = 0;
    sessions.set(TF02_TEST_SESSION_ID, {
      id: "foreign-legacy",
      userId: "different-owner",
      name: "TF-02 WhatsApp test",
      sessionId: TF02_TEST_SESSION_ID,
      status: "STOPPED",
    });
    const forbidden = await sessionsRoute.POST({ json: async () => ({}) }, {});
    assert.equal(forbidden.status, 403);
    assert.deepEqual(calls, [
      "auth",
      ["session-read", TF02_TEST_SESSION_ID],
      ["session-read", TF02_FRESH_TEST_SESSION_ID],
      ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
    ]);
  });
});

test("TF-02 creation recovers unique-constraint races without crossing owners", async () => {
  await withTf02TestMode(async () => {
    const scenarios = [
      {
        targetId: TF02_FRESH_TEST_SESSION_ID,
        existing: [[TF02_TEST_SESSION_ID, {
          id: "existing-legacy",
          userId: "superadmin",
          name: "TF-02 WhatsApp test",
          sessionId: TF02_TEST_SESSION_ID,
          status: "STOPPED",
        }]],
        name: "TF-02 WhatsApp test (fresh session)",
      },
      {
        targetId: TF02_SECOND_FRESH_TEST_SESSION_ID,
        existing: [
          [TF02_TEST_SESSION_ID, {
            id: "existing-legacy",
            userId: "superadmin",
            name: "TF-02 WhatsApp test",
            sessionId: TF02_TEST_SESSION_ID,
            status: "STOPPED",
          }],
          [TF02_FRESH_TEST_SESSION_ID, {
            id: "existing-fresh",
            userId: "superadmin",
            name: "TF-02 WhatsApp test (fresh session)",
            sessionId: TF02_FRESH_TEST_SESSION_ID,
            status: "STOPPED",
          }],
        ],
        name: "TF-02 WhatsApp test (fresh session 2)",
      },
    ];
    for (const scenario of scenarios) {
      for (const ownerId of ["superadmin", "different-owner"]) {
        const calls = [];
        const sessions = new Map(scenario.existing);
        const dependencies = nextServerDependencies(calls);
        dependencies["@/lib/api-auth"].getAuthenticatedUser = async () => {
          calls.push("auth");
          return { id: "superadmin", role: "SUPERADMIN", authMethod: "session" };
        };
        dependencies["@/lib/prisma"].prisma.session.findUnique = async ({ where }) => {
          calls.push(["session-read", where.sessionId]);
          return sessions.get(where.sessionId) || null;
        };
        dependencies["@/modules/whatsapp/manager"] = {
          waManager: {
            createSession: async (...args) => {
              calls.push(["createSession", ...args]);
              sessions.set(scenario.targetId, {
                id: "race-winner",
                userId: ownerId,
                name: scenario.name,
                sessionId: scenario.targetId,
                status: "STOPPED",
              });
              throw { code: "P2002" };
            },
          },
        };
        const sessionsRoute = loadTypeScriptModule(
          "src/app/api/sessions/route.ts",
          dependencies,
        );
        const response = await sessionsRoute.POST({ json: async () => ({}) }, {});
        assert.equal(response.status, ownerId === "superadmin" ? 200 : 403);
        if (ownerId === "superadmin") {
          assert.equal(response.body.data.sessionId, scenario.targetId);
        }
        assert.deepEqual(calls, [
          "auth",
          ["session-read", TF02_TEST_SESSION_ID],
          ["session-read", TF02_FRESH_TEST_SESSION_ID],
          ["session-read", TF02_SECOND_FRESH_TEST_SESSION_ID],
          ["createSession", "superadmin", "TF-02 WhatsApp test", scenario.targetId],
          ["session-read", scenario.targetId],
        ]);
      }
    }
  });
});

test("TF-02 session access grants only the two approved STAFF accounts", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const dependencies = {
      "next/server": {
        NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) },
      },
      "@/lib/prisma": {
        prisma: {
          session: {
            findFirst: async () => ({ id: "database-session", sessionId: TF02_TEST_SESSION_ID, userId: "superadmin" }),
          },
          user: {
            findUnique: async ({ where }) => ({
              id: `user:${where.email}`,
              email: where.email,
              role: "STAFF",
            }),
          },
          sessionAccess: {
            count: async () => 0,
            findUnique: async () => null,
            create: async args => {
              calls.push(["createAccess", args.data.userId, args.data.canHandle]);
              return args.data;
            },
          },
        },
      },
      "@/lib/api-auth": {
        getAuthenticatedUser: async () => ({ id: "superadmin", role: "SUPERADMIN", authMethod: "session" }),
        isSessionOwner: async () => true,
      },
      "zod": { z },
      "@/modules/whatsapp/ai/attendance-runtime-service": { attendanceService: {} },
      "@/lib/attendance-socket": { emitAttendanceUpdate() {} },
      "@/server/socket": { revokeUserAttendanceRooms: async () => {} },
      "@/lib/runtime-mode": runtimeMode,
    };
    const accessRoute = loadTypeScriptModule(
      "src/app/api/sessions/[sessionId]/access/route.ts",
      dependencies,
    );
    const grant = email => accessRoute.POST(
      { json: async () => ({ email, canHandle: true }) },
      { params: Promise.resolve({ sessionId: TF02_TEST_SESSION_ID }) },
    );
    const staffA = await grant("tf01a.staff-a@example.test");
    const staffB = await grant("tf01a.staff-b@example.test");
    assert.equal(staffA.status, 201);
    assert.equal(staffB.status, 201);
    assert.deepEqual(calls, [
      ["createAccess", "user:tf01a.staff-a@example.test", true],
      ["createAccess", "user:tf01a.staff-b@example.test", true],
    ]);

    calls.length = 0;
    const unapproved = await grant("other.staff@example.test");
    assert.equal(unapproved.status, 403);
    assert.deepEqual(calls, []);
  });
});

test("TF-02 manager creates a stopped session with only the approved AI contact", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const dependencies = {
      ...managerDependencies(calls),
      "@/lib/runtime-mode": runtimeMode,
    };
    dependencies["@/lib/prisma"].prisma.$transaction = async action =>
      action(dependencies["@/lib/prisma"].prisma);
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/manager.ts",
      dependencies,
      { global: {} },
    );
    const manager = loadedModule.WhatsAppManager.getInstance();
    manager.setup({});
    const result = await manager.createSession("superadmin", "ignored", TF02_TEST_SESSION_ID);
    const createCall = calls.find(call => Array.isArray(call) && call[0] === "session.create");
    assert.equal(result.sessionId, TF02_TEST_SESSION_ID);
    assert.equal(result.status, "STOPPED");
    assert.equal(createCall[1].data.sessionId, TF02_TEST_SESSION_ID);
    assert.equal(createCall[1].data.name, "TF-02 WhatsApp test");
    assert.equal(createCall[1].data.botConfig.create.enabled, false);
    assert.equal(createCall[1].data.config.aiWhatsapp.allowedJids.length, 1);
    assert.equal(
      createCall[1].data.config.aiWhatsapp.allowedJids[0],
      controlledWhatsAppTestContactJid(TF02_TEST_SESSION_ID),
    );

    calls.length = 0;
    const freshResult = await manager.createSession(
      "superadmin",
      "ignored",
      TF02_FRESH_TEST_SESSION_ID,
    );
    const freshCreateCall = calls.find(call => Array.isArray(call) && call[0] === "session.create");
    assert.equal(freshResult.sessionId, TF02_FRESH_TEST_SESSION_ID);
    assert.equal(freshResult.status, "STOPPED");
    assert.equal(freshCreateCall[1].data.sessionId, TF02_FRESH_TEST_SESSION_ID);
    assert.equal(freshCreateCall[1].data.name, "TF-02 WhatsApp test (fresh session)");
    assert.equal(freshCreateCall[1].data.botConfig.create.enabled, false);
    assert.equal(
      freshCreateCall[1].data.config.aiWhatsapp.allowedJids[0],
      controlledWhatsAppTestContactJid(TF02_FRESH_TEST_SESSION_ID),
    );

    calls.length = 0;
    const secondFreshResult = await manager.createSession(
      "superadmin",
      "ignored",
      TF02_SECOND_FRESH_TEST_SESSION_ID,
    );
    const secondFreshCreateCall = calls.find(call => Array.isArray(call) && call[0] === "session.create");
    assert.equal(secondFreshResult.sessionId, TF02_SECOND_FRESH_TEST_SESSION_ID);
    assert.equal(secondFreshResult.status, "STOPPED");
    assert.equal(secondFreshCreateCall[1].data.sessionId, TF02_SECOND_FRESH_TEST_SESSION_ID);
    assert.equal(secondFreshCreateCall[1].data.name, "TF-02 WhatsApp test (fresh session 2)");
    assert.equal(secondFreshCreateCall[1].data.botConfig.create.enabled, false);
    assert.equal(
      secondFreshCreateCall[1].data.config.aiWhatsapp.allowedJids[0],
      controlledWhatsAppTestContactJid(TF02_SECOND_FRESH_TEST_SESSION_ID),
    );

    calls.length = 0;
    dependencies["@/lib/prisma"].prisma.authState.count = async ({ where }) => {
      calls.push(["authState.count", where.sessionId]);
      return 1;
    };
    await assert.rejects(
      manager.createSession("superadmin", "ignored", TF02_SECOND_FRESH_TEST_SESSION_ID),
      /TF02_TEST_SESSION_AUTH_STATE_EXISTS/,
    );
    assert.deepEqual(calls, [
      "session.findUnique",
      ["authState.count", TF02_SECOND_FRESH_TEST_SESSION_ID],
    ]);

    calls.length = 0;
    await assert.rejects(manager.createSession("superadmin", "ignored", "other-session"), /TF02_TEST_SESSION_SCOPE/);
    assert.deepEqual(calls, []);
  });
});

test("manager methods cannot load, start, stop, restart, pair, or delete WhatsApp sessions in controlled mode", async () => {
  await withTestMode("true", async () => {
    const calls = [];
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/manager.ts",
      {
        ...managerDependencies(calls),
        "@/lib/runtime-mode": { assertOperationalMode },
      },
      { global: {} },
    );
    const manager = loadedModule.WhatsAppManager.getInstance();

    await assert.rejects(manager.loadSessions(), /CONTROLLED_TEST_MODE/);
    await assert.rejects(manager.startSession("test-session"), /CONTROLLED_TEST_MODE/);
    await assert.rejects(manager.stopSession("test-session"), /CONTROLLED_TEST_MODE/);
    await assert.rejects(manager.restartSession("test-session"), /CONTROLLED_TEST_MODE/);
    await assert.rejects(manager.requestPairingCode("test-session", "synthetic"), /CONTROLLED_TEST_MODE/);
    await assert.rejects(manager.deleteSession("test-session"), /CONTROLLED_TEST_MODE/);
    assert.deepEqual(calls, []);
  });
});

test("instance init and pairing cannot reach Prisma or Baileys in controlled mode", async () => {
  await withTestMode("true", async () => {
    const calls = [];
    const socket = { ev: { on() {} }, end() { calls.push("socket.end"); } };
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      {
        ...instanceDependencies(calls, socket),
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const instance = new loadedModule.WhatsAppInstance("test-session", "owner", {});

    await assert.rejects(instance.init(), /whatsapp-session-not-approved/);
    assert.equal(instance.socket, null);
    await assert.rejects(instance.requestPairingCode("synthetic"), /CONTROLLED_TEST_MODE/);
    assert.deepEqual(calls, []);
  });
});

test("instance init blocks the other allowlisted sessions before Prisma or Baileys", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const socket = { ev: { on() {} }, end() { calls.push("socket.end"); } };
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      instanceDependencies(calls, socket),
    );

    for (const sessionId of [TF02_TEST_SESSION_ID, TF02_FRESH_TEST_SESSION_ID]) {
      const instance = new loadedModule.WhatsAppInstance(sessionId, "owner", {});
      await assert.rejects(instance.init(), /whatsapp-session-not-approved/);
    }
    assert.deepEqual(calls, []);
  });
});

test("TF-02 instance disables broad sync and enforces verified account and text-only outbound", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const listeners = {};
    const targetJid = controlledWhatsAppTestContactJid(TF02_SECOND_FRESH_TEST_SESSION_ID);
    const socket = {
      user: { id: "15550000001:4@s.whatsapp.net" },
      ev: { on: (name, listener) => { listeners[name] = listener; } },
      end: () => calls.push("socket.end"),
      sendMessage: async (jid, content) => {
        calls.push(["sendMessage", jid, content]);
        return { key: { id: "outgoing-id" } };
      },
    };
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      {
        ...instanceDependencies(calls, socket),
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const io = { to: () => ({ emit() {} }) };
    const instance = new loadedModule.WhatsAppInstance(TF02_SECOND_FRESH_TEST_SESSION_ID, "owner", io);

    await instance.init();
    const options = calls.find(call => Array.isArray(call) && call[0] === "socket-options")[1];
    assert.equal(options.syncFullHistory, false);
    assert.equal(options.markOnlineOnConnect, false);
    assert.ok(calls.includes("bindSessionStore"));
    assert.equal(calls.includes("bindContactSync"), false);

    await listeners["connection.update"]({ connection: "open" });
    assert.equal(instance.status, "CONNECTED");
    assert.equal(calls.includes("syncGroups"), false);
    assert.equal(calls.includes("bindPpGuard"), false);

    await assert.rejects(
      socket.sendMessage("15559999999@s.whatsapp.net", { text: "blocked" }),
      /TF02_TEST_RECIPIENT_BLOCKED/,
    );
    await assert.rejects(
      socket.sendMessage(targetJid, { image: Buffer.from("blocked") }),
      /TF02_TEST_TEXT_ONLY/,
    );
    await socket.sendMessage(targetJid, { text: "approved" });
    assert.equal(calls.filter(call => Array.isArray(call) && call[0] === "sendMessage").length, 1);
  });
});

test("TF-02 instance refuses a connected account that does not match the approved account", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const listeners = {};
    const socket = {
      user: { id: "15559999999@s.whatsapp.net" },
      ev: { on: (name, listener) => { listeners[name] = listener; } },
      end: error => calls.push(["socket.end", error.message]),
      sendMessage: async () => ({}),
    };
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      {
        ...instanceDependencies(calls, socket),
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const instance = new loadedModule.WhatsAppInstance(
      TF02_SECOND_FRESH_TEST_SESSION_ID,
      "owner",
      { to: () => ({ emit() {} }) },
    );
    await instance.init();
    assert.equal(isControlledWhatsAppTestAccount(TF02_SECOND_FRESH_TEST_SESSION_ID, socket.user.id), false);
    await listeners["connection.update"]({ connection: "open" });
    assert.equal(instance.status, "STOPPED");
    assert.ok(calls.some(call => Array.isArray(call) && call[0] === "socket.end" && call[1] === "TF02_TEST_ACCOUNT_MISMATCH"));
    assert.equal(instance.socket, null);
    assert.equal(calls.includes("syncGroups"), false);
  });
});

test("TF-02 mismatch disconnect removes the instance without crashing", async () => {
  await withTf02TestMode(async () => {
    const calls = [];
    const listeners = {};
    const socket = {
      user: { id: "15559999999@s.whatsapp.net" },
      ev: { on: (name, listener) => { listeners[name] = listener; } },
      end: error => calls.push(["socket.end", error.message]),
      sendMessage: async () => ({}),
    };
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      {
        ...instanceDependencies(calls, socket),
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const instance = new loadedModule.WhatsAppInstance(
      TF02_SECOND_FRESH_TEST_SESSION_ID,
      "owner",
      { to: () => ({ emit() {} }) },
    );
    let removedFromManager = false;
    instance.onRemovedFromManager = () => { removedFromManager = true; };

    await instance.init();
    await listeners["connection.update"]({ connection: "open" });
    await listeners["connection.update"]({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 428 } } },
    });

    assert.equal(instance.status, "STOPPED");
    assert.equal(removedFromManager, true);
    assert.equal(calls.some(call => Array.isArray(call) && call[0] === "log-error"), false);
  });
});

test("AuthState persistence failure stops the active socket without an unhandled rejection", async () => {
  await withTestMode(undefined, async () => {
    const calls = [];
    const listeners = {};
    const socket = {
      ev: { on: (name, listener) => { listeners[name] = listener; } },
      sendMessage: async () => ({}),
      end: error => calls.push(["socket.end", error.message]),
    };
    const persistenceError = new Error("AUTH_STATE_WRITE_FAILED");
    const loadedModule = loadTypeScriptModule(
      "src/modules/whatsapp/instance.ts",
      {
        ...instanceDependencies(calls, socket, () => Promise.reject(persistenceError)),
        "@/lib/runtime-mode": runtimeMode,
      },
    );
    const instance = new loadedModule.WhatsAppInstance("test-session", "owner", {});

    await instance.init();
    listeners["creds.update"]();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(instance.isStopped, true);
    assert.deepEqual(calls.filter(call => Array.isArray(call) && call[0] === "socket.end"), [
      ["socket.end", "AUTH_STATE_PERSISTENCE_FAILED"],
    ]);
    assert.ok(calls.some(call => Array.isArray(call) && call[0] === "log-error"));
  });
});

function cronDependencies(calls, callbacks) {
  const prisma = {
    scheduledMessage: {
      findMany: async () => { calls.push("scheduled.findMany"); return []; },
      updateMany: async () => { calls.push("scheduled.updateMany"); return { count: 1 }; },
      update: async () => { calls.push("scheduled.update"); },
    },
    systemConfig: { findUnique: async () => null },
  };
  return {
    "node-cron": {
      default: {
        schedule: (_expression, callback) => {
          callbacks.push(callback);
          calls.push("cron.schedule");
        },
      },
    },
    "@/lib/prisma": { prisma },
    "@/modules/whatsapp/manager": { waManager: { getInstance: () => { calls.push("manager.getInstance"); return null; } } },
    "@/lib/scheduler-time": { getNextCronOccurrence: () => new Date() },
    "@/lib/scheduler-timezone": { resolveSchedulerTimezone: () => "UTC" },
    "./logger": { logger: { info() {}, warn() {}, error() {} } },
    "./supabase/store": { storeConfigured: () => true },
    "./supabase/scheduled-message-state": {
      scheduledMessageState: { claim: async () => ({ claimed: false, status: "PENDING" }), finish: async () => true },
    },
    "@/modules/whatsapp/ai/attendance-runtime-service": {
      attendanceService: {},
      requireAttendanceHistoryProvider() {},
    },
    "@/modules/whatsapp/ai/attendance-read-gate": { attendanceBlocksAutomation: async () => false },
    "@/lib/runtime-mode": { isScheduledSendingEnabled },
    // Inatividade: linhas marcadas nunca aparecem nos fixtures (mediaType
    // undefined) — os predicados mockados retornam false e o serviço real
    // não é exercitado nestes testes de controle do cron.
    "./clinic/inactivity-service": {
      defaultInactivityDeps: () => ({}),
      isInactivityWarn: () => false,
      isInactivityClose: () => false,
      runInactivityClose: async () => ({ closed: false, reason: "mock" }),
      warnRowIsStale: async () => false,
      reconcileInactivityCycles: async () => ({ scanned: 0, created: 0 }),
      INACTIVITY_CLOSE_AFTER_MS: 30 * 60 * 1000,
    },
  };
}

test("cron requires explicit enablement and controlled mode blocks registration and callbacks", async () => {
  const calls = [];
  const callbacks = [];
  const previous = process.env.WA_AKG_SCHEDULER_ENABLED;
  const previousIsolated = process.env.WA_AKG_ISOLATED_DEV_MODE;
  delete process.env.WA_AKG_ISOLATED_DEV_MODE;
  delete process.env.WA_AKG_SCHEDULER_ENABLED;
  const loadedModule = loadTypeScriptModule(
    "src/lib/cron.ts",
    cronDependencies(calls, callbacks),
  );

  try {
    await withTestMode(undefined, async () => {
      loadedModule.initScheduler();
      assert.deepEqual(calls, []);
      process.env.WA_AKG_SCHEDULER_ENABLED = "true";
      loadedModule.initScheduler();
      assert.deepEqual(calls, ["cron.schedule"]);
      process.env.WA_AKG_SCHEDULER_ENABLED = "false";
      await callbacks[0]();
      assert.deepEqual(calls, ["cron.schedule"]);
    });
    process.env.WA_AKG_SCHEDULER_ENABLED = "true";
    await withTestMode("true", async () => {
      loadedModule.initScheduler();
      await callbacks[0]();
      assert.deepEqual(calls, ["cron.schedule"]);
    });
    await withTestMode(undefined, async () => {
      process.env.WA_AKG_ISOLATED_DEV_MODE = "true";
      loadedModule.initScheduler();
      await callbacks[0]();
      assert.deepEqual(calls, ["cron.schedule"]);
    });
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_SCHEDULER_ENABLED;
    else process.env.WA_AKG_SCHEDULER_ENABLED = previous;
    if (previousIsolated === undefined) delete process.env.WA_AKG_ISOLATED_DEV_MODE;
    else process.env.WA_AKG_ISOLATED_DEV_MODE = previousIsolated;
  }
});

test("legacy scheduler does not start or query, and already scheduled callbacks no-op", async () => {
  const calls = [];
  let intervalCallback;
  const previous = process.env.WA_AKG_SCHEDULER_ENABLED;
  const previousIsolated = process.env.WA_AKG_ISOLATED_DEV_MODE;
  delete process.env.WA_AKG_ISOLATED_DEV_MODE;
  delete process.env.WA_AKG_SCHEDULER_ENABLED;
  const loadedModule = loadTypeScriptModule(
    "src/modules/whatsapp/scheduler.ts",
    {
      "@/lib/prisma": {
        prisma: {
          scheduledMessage: {
            findMany: async () => { calls.push("scheduled.findMany"); return []; },
            update: async () => { calls.push("scheduled.update"); },
          },
        },
      },
      "./manager": { waManager: { getInstance() { calls.push("manager.getInstance"); return null; } } },
      "@/modules/whatsapp/manager": { waManager: { getInstance() { calls.push("manager.getInstance"); return null; } } },
      "@/lib/logger": { logger: { debug() {}, info() {}, warn() {}, error() {}, success() {} } },
      "./ai/attendance-runtime-service": {
        attendanceService: {},
        requireAttendanceHistoryProvider() {},
      },
      "./ai/attendance-read-gate": {
        attendanceBlocksAutomation: async () => false,
        dispatchIfAutomated: async (_gate, send) => send(),
      },
      "@/lib/runtime-mode": { isScheduledSendingEnabled },
    },
    {
      setInterval: callback => {
        intervalCallback = callback;
        calls.push("setInterval");
      },
    },
  );

  try {
    await withTestMode(undefined, async () => {
      loadedModule.startScheduler();
      assert.deepEqual(calls, []);
      process.env.WA_AKG_SCHEDULER_ENABLED = "true";
      loadedModule.startScheduler();
      assert.deepEqual(calls, ["scheduled.findMany", "setInterval"]);
      process.env.WA_AKG_SCHEDULER_ENABLED = "false";
      await intervalCallback();
      assert.deepEqual(calls, ["scheduled.findMany", "setInterval"]);
    });
    process.env.WA_AKG_SCHEDULER_ENABLED = "true";
    await withTestMode("true", async () => {
      loadedModule.startScheduler();
      await intervalCallback();
      assert.deepEqual(calls, ["scheduled.findMany", "setInterval"]);
    });
    await withTestMode(undefined, async () => {
      process.env.WA_AKG_ISOLATED_DEV_MODE = "true";
      loadedModule.startScheduler();
      await intervalCallback();
      assert.deepEqual(calls, ["scheduled.findMany", "setInterval"]);
    });
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_SCHEDULER_ENABLED;
    else process.env.WA_AKG_SCHEDULER_ENABLED = previous;
    if (previousIsolated === undefined) delete process.env.WA_AKG_ISOLATED_DEV_MODE;
    else process.env.WA_AKG_ISOLATED_DEV_MODE = previousIsolated;
  }
});

test("cron releases a claimed message when disabled during attendance lookup", async () => {
  const calls = [];
  const callbacks = [];
  const deps = cronDependencies(calls, callbacks);
  const previous = process.env.WA_AKG_SCHEDULER_ENABLED;
  const message = { id: "m", jid: "test", session: { sessionId: "s", userId: "u" } };
  let queries = 0;
  deps["@/lib/prisma"].prisma.scheduledMessage.findMany = async () => (++queries === 1 ? [] : [message]);
  deps["@/modules/whatsapp/manager"].waManager.getInstance = () => ({
    socket: { sendMessage: async () => calls.push("send") },
  });
  deps["./supabase/scheduled-message-state"].scheduledMessageState = {
    claim: async () => ({ claimed: true, attempt_count: 1 }),
    finish: async (_id, _attempt, state) => { calls.push(state); return true; },
  };
  deps["@/modules/whatsapp/ai/attendance-read-gate"].attendanceBlocksAutomation = async () => {
    process.env.WA_AKG_SCHEDULER_ENABLED = "false";
    return false;
  };
  try {
    await withTestMode(undefined, async () => {
      process.env.WA_AKG_SCHEDULER_ENABLED = "true";
      loadTypeScriptModule("src/lib/cron.ts", deps).initScheduler();
      await callbacks[0]();
      assert.equal(calls.includes("send"), false);
      assert.ok(calls.includes("PENDING"));
      assert.equal(calls.filter(call => call === "scheduled.updateMany").length, 2);
    });
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_SCHEDULER_ENABLED;
    else process.env.WA_AKG_SCHEDULER_ENABLED = previous;
  }
});

test("legacy scheduler skips dispatch when disabled during attendance lookup", async () => {
  const calls = [];
  const previous = process.env.WA_AKG_SCHEDULER_ENABLED;
  let intervalCallback;
  let queries = 0;
  const message = { id: "m", jid: "test", content: "test", session: { sessionId: "s", userId: "u" } };
  const loadedModule = loadTypeScriptModule("src/modules/whatsapp/scheduler.ts", {
    "@/lib/prisma": { prisma: { scheduledMessage: {
      findMany: async () => (++queries === 1 ? [] : [message]),
      update: async () => calls.push("update"),
    } } },
    "./manager": { waManager: { getInstance: () => ({ socket: { sendMessage: async () => calls.push("send") } }) } },
    "@/lib/logger": { logger: { debug() {}, info() {}, warn() {}, error() {}, success() {} } },
    "./ai/attendance-runtime-service": { attendanceService: {}, requireAttendanceHistoryProvider() {} },
    "./ai/attendance-read-gate": {
      attendanceBlocksAutomation: async () => { process.env.WA_AKG_SCHEDULER_ENABLED = "false"; return false; },
      dispatchIfAutomated: async (gate, send) => { if (await gate()) return false; await send(); return true; },
    },
    "@/lib/runtime-mode": { isScheduledSendingEnabled },
  }, { setInterval: callback => { intervalCallback = callback; } });
  try {
    await withTestMode(undefined, async () => {
      process.env.WA_AKG_SCHEDULER_ENABLED = "true";
      loadedModule.startScheduler();
      await intervalCallback();
      assert.deepEqual(calls, []);
    });
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_SCHEDULER_ENABLED;
    else process.env.WA_AKG_SCHEDULER_ENABLED = previous;
  }
});

test("cron leaves a deferred claim for reconciliation if release fails", async () => {
  const calls = [];
  const callbacks = [];
  const deps = cronDependencies(calls, callbacks);
  const previous = process.env.WA_AKG_SCHEDULER_ENABLED;
  const message = { id: "m", jid: "test", session: { sessionId: "s", userId: "u" } };
  let queries = 0;
  deps["@/lib/prisma"].prisma.scheduledMessage.findMany = async () => (++queries === 1 ? [] : [message]);
  deps["@/modules/whatsapp/manager"].waManager.getInstance = () => ({
    socket: { sendMessage: async () => calls.push("send") },
  });
  deps["./supabase/scheduled-message-state"].scheduledMessageState = {
    claim: async () => ({ claimed: true, attempt_count: 1 }),
    finish: async (_id, _attempt, state) => { calls.push(state); throw new Error("release failed"); },
  };
  deps["@/modules/whatsapp/ai/attendance-read-gate"].attendanceBlocksAutomation = async () => true;
  try {
    await withTestMode(undefined, async () => {
      process.env.WA_AKG_SCHEDULER_ENABLED = "true";
      loadTypeScriptModule("src/lib/cron.ts", deps).initScheduler();
      await callbacks[0]();
      assert.deepEqual(calls, ["cron.schedule", "scheduled.updateMany", "PENDING"]);
    });
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_SCHEDULER_ENABLED;
    else process.env.WA_AKG_SCHEDULER_ENABLED = previous;
  }
});
