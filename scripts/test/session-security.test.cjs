/* eslint-disable @typescript-eslint/no-require-imports -- CJS loader interception isolates route dependencies before import. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

async function withOperationalMode(action) {
  const previous = process.env.WA_AKG_TEST_MODE;
  delete process.env.WA_AKG_TEST_MODE;
  try {
    return await action();
  } finally {
    if (previous !== undefined) process.env.WA_AKG_TEST_MODE = previous;
  }
}

// All external I/O is replaced before the actual route modules are loaded.
const calls = [];
const webhookSent = [];
const webhookPending = [];
const webhookLogs = [];
let currentUser;
let assigned = false;
let revoked = false;
const fixture = {
  id: "internal", sessionId: "external", userId: "owner",
  qr: "synthetic-qr", config: { private: "synthetic-config" },
  botConfig: { removeBgApiKey: "synthetic-key" },
  webhooks: [{ secret: "synthetic-secret" }],
  status: "CONNECTED",
};
let liveInstance = {
  socket: { user: { id: "synthetic-user" } },
  qr: "synthetic-qr",
  pairingCode: "synthetic-pair",
  status: "CONNECTED",
};
const prisma = {
  session: {
    findFirst: async ({ where }) => where.OR.some(x =>
      (x.id === fixture.id || x.sessionId === fixture.sessionId) &&
      (!x.userId || x.userId === fixture.userId)) ? fixture : null,
    findUnique: async ({ where, select } = {}) => select?.sessionId && where?.sessionId?.toLowerCase() === runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID
      ? { sessionId: runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID } : fixture,
    update: async () => fixture,
    findMany: async ({ where }) => !where || where?.userId === "owner" ? [fixture] :
      where?.id?.in?.includes(fixture.id) ? [fixture] : [],
  },
  sessionAccess: {
    findUnique: async () => revoked ? null : { userId: currentUser.id },
    findMany: async () => revoked ? [] : [{ sessionId: fixture.id }],
  },
  webhook: {
    findMany: async ({ where }) => {
      if (!where.isActive) return [];
      assert.deepEqual(where, {
        isActive: true,
        AND: [
          { OR: [{ sessionId: null }, { sessionId: fixture.id }] },
          { OR: [
            { user: { sessions: { some: { id: fixture.id } } } },
            { user: { role: "SUPERADMIN" } },
          ] },
        ],
      });
      return [
        { id: "owner-hook", userId: "owner", sessionId: null, isActive: true, url: "https://owner.invalid", events: ["connection.update"] },
        { id: "admin-hook", userId: "admin", sessionId: fixture.id, isActive: true, url: "https://admin.invalid", events: ["connection.update"] },
        { id: "reader-global", userId: "reader", sessionId: null, isActive: true, url: "https://reader.invalid", events: ["connection.update"] },
        { id: "reader-session", userId: "reader", sessionId: fixture.id, isActive: true, url: "https://reader.invalid", events: ["connection.update"] },
        { id: "handler-session", userId: "handler", sessionId: fixture.id, isActive: true, url: "https://handler.invalid", events: ["connection.update"] },
        { id: "other-session", userId: "owner", sessionId: "other", isActive: true, url: "https://other.invalid", events: ["connection.update"] },
      ].filter(h => h.isActive && (h.sessionId === null || h.sessionId === fixture.id) &&
        (h.userId === fixture.userId || h.userId === "admin"));
    },
    findFirst: async () => ({ id: "hook", url: "https://owner.invalid", secret: null }),
    create: async () => ({ id: "hook" }),
    update: async () => ({ id: "hook" }),
    delete: async () => ({}),
  },
  webhookLog: { create: async ({ data }) => { webhookLogs.push(data); return {}; }, deleteMany: async () => ({}), findMany: async () => [], count: async () => 0 },
  botConfig: { upsert: async () => ({}) },
};
const socket = {
  user: { id: "synthetic-user" },
  groupParticipantsUpdate: async () => { calls.push("group"); return []; },
  readMessages: async () => { calls.push("readMessages"); },
  chatModify: async () => { calls.push("chatModify"); },
  logout: async () => { calls.push("logout"); },
};
liveInstance.socket = socket;
let instanceAccessCount = 0;
const manager = {
  getInstance: sessionId => {
    instanceAccessCount++;
    runtimeMode.assertOperationalMode("whatsapp-instance-access", sessionId);
    return liveInstance;
  },
  startSession: async () => { calls.push("start"); },
  stopSession: async () => { calls.push("stop"); },
  restartSession: async () => { calls.push("restart"); },
  requestPairingCode: async () => { calls.push("pair"); return "synthetic-pair"; },
};
const attendanceService = {
  getAttendance: async (principal, _session, jid) => ({
    ok: principal.userId === "owner" || principal.userId === "admin" ||
      (principal.userId === "handler" && assigned && !revoked && jid === "assigned"),
  }),
};
const authStub = {
  getAuthenticatedUser: async () => currentUser,
  canAccessSession: async () => !revoked || ["owner", "admin"].includes(currentUser.id),
  isSessionOwner: async () => ["owner", "admin"].includes(currentUser.id),
};
const runtimeMode = require("../../src/lib/runtime-mode.ts");
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/api-auth") return authStub;
  if (request === "@/lib/prisma" || request === "./prisma") return { prisma };
  if (request === "@/modules/whatsapp/manager") return { waManager: manager };
  if (request === "@/lib/runtime-mode") return runtimeMode;
  if (request === "@/lib/controlled-label-guard") return require("../../src/lib/controlled-label-guard.ts");
  if (request === "@/modules/whatsapp/ai/attendance-runtime-service") return { attendanceService };
  if (request === "@/lib/webhook") return { testWebhook: async () => ({ success: true }) };
  if (request === "./webhook-transport") {
    const transport = originalLoad.call(this, request, parent, isMain);
    return {
      ...transport,
      requestWebhook: (url, body, headers, timeout) => {
        const pending = transport.requestWebhook(url, body, headers, timeout, {
          resolve: async hostname => {
            if (hostname === "dns-failure.invalid") throw new Error("https://leakuser:leakpassword@dns-failure.invalid/?leakquery");
            return [{ address: "8.8.8.8", family: 4 }];
          },
          request: async options => {
            webhookSent.push(options.url.origin);
            if (options.url.hostname === "redirect.invalid") {
              return { ok: false, status: 307, statusText: "", headers: { location: "https://leakuser:leakpassword@other.invalid/?leakquery" }, body: "" };
            }
            return { ok: true, status: 200, statusText: "OK", headers: {}, body: "" };
          },
        });
        webhookPending.push(pending);
        return pending;
      },
    };
  }
  if (request === "./auth") return { auth: async () => null };
  if (request === "./logger") return { logger: { error() {}, warn() {} } };
  if (request === "./jid-utils") return { resolveToPhoneJidBySessionId() {}, isLidJid() {} };
  if (request === "@whiskeysockets/baileys") return {};
  if (request === "qrcode") return { toDataURL: async () => "synthetic-image" };
  return originalLoad.call(this, request, parent, isMain);
};

const action = require("../../src/app/api/sessions/[sessionId]/[action]/route.ts");
const qr = require("../../src/app/api/sessions/[sessionId]/qr/route.ts");
const detail = require("../../src/app/api/sessions/[sessionId]/route.ts");
const bot = require("../../src/app/api/sessions/[sessionId]/bot-config/route.ts");
const settings = require("../../src/app/api/sessions/[sessionId]/settings/route.ts");
const hooks = require("../../src/app/api/webhooks/[sessionId]/route.ts");
const hook = require("../../src/app/api/webhooks/[sessionId]/[id]/route.ts");
const hookTest = require("../../src/app/api/webhooks/[sessionId]/[id]/test/route.ts");
const hookLogs = require("../../src/app/api/webhooks/[sessionId]/[id]/logs/route.ts");
const group = require("../../src/app/api/groups/[sessionId]/[jid]/members/route.ts");
const read = require("../../src/app/api/chat/[sessionId]/[jid]/read/route.ts");
const chatList = require("../../src/app/api/chat/[sessionId]/route.ts");
const chatMessages = require("../../src/app/api/chat/[sessionId]/[jid]/route.ts");
const chatLabelBatch = require("../../src/app/api/labels/[sessionId]/chats/route.ts");
const chatLabelAssignment = require("../../src/app/api/labels/[sessionId]/chat/[jid]/labels/route.ts");
const labels = require("../../src/app/api/labels/[sessionId]/route.ts");
const label = require("../../src/app/api/labels/[sessionId]/[labelId]/route.ts");
const chatsByLabel = require("../../src/app/api/chats/[sessionId]/by-label/[labelId]/route.ts");
const apiAuth = require("../../src/lib/api-auth.ts");
const { dispatchWebhook, testWebhook } = require("../../src/lib/webhook.ts");

const request = body => ({ json: async () => body || {}, url: "http://localhost/" });
const params = extra => ({ params: Promise.resolve({ sessionId: "external", jid: "assigned", id: "hook", ...extra }) });
const principal = id => ({ id, role: id === "admin" ? "SUPERADMIN" : id === "owner" ? "OWNER" : "STAFF", authMethod: "session" });

test("controlled mode blocks legacy chat read APIs before querying messages", async () => {
  const previous = process.env.WA_AKG_TEST_MODE;
  process.env.WA_AKG_TEST_MODE = "true";
  currentUser = principal("admin");
  try {
    assert.equal((await chatList.GET(request(), params())).status, 403);
    assert.equal((await chatMessages.GET(request(), params())).status, 403);
  } finally {
    if (previous === undefined) delete process.env.WA_AKG_TEST_MODE;
    else process.env.WA_AKG_TEST_MODE = previous;
  }
});

test("disabled TF-02 runtime blocks chat label reads and mutations", async () => {
  const previousMode = process.env.WA_AKG_TEST_MODE;
  const previousEnabled = process.env.WA_AKG_TF02_WHATSAPP_ENABLED;
  process.env.WA_AKG_TEST_MODE = "true";
  process.env.WA_AKG_TF02_WHATSAPP_ENABLED = "false";
  currentUser = principal("admin");
  try {
    for (const id of [runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID, runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID.toUpperCase()]) {
      const target = params({ sessionId: id, labelId: "label" });
      assert.equal((await chatLabelBatch.GET(request(), target)).status, 403);
      assert.equal((await chatLabelAssignment.GET(request(), target)).status, 403);
      assert.equal((await chatLabelAssignment.PUT(request({ action: "add", labelIds: ["label"] }), target)).status, 403);
      assert.equal((await labels.GET(request(), target)).status, 403);
      assert.equal((await labels.POST(request({ name: "test" }), target)).status, 403);
      assert.equal((await label.PUT(request({ name: "test" }), target)).status, 403);
      assert.equal((await label.DELETE(request(), target)).status, 403);
      assert.equal((await chatsByLabel.GET(request(), target)).status, 403);
    }
  } finally {
    if (previousMode === undefined) delete process.env.WA_AKG_TEST_MODE;
    else process.env.WA_AKG_TEST_MODE = previousMode;
    if (previousEnabled === undefined) delete process.env.WA_AKG_TF02_WHATSAPP_ENABLED;
    else process.env.WA_AKG_TF02_WHATSAPP_ENABLED = previousEnabled;
  }
});

test("administrative endpoints deny shared readers and handlers before side effects", async () => withOperationalMode(async () => {
  for (const id of ["reader", "handler"]) {
    currentUser = principal(id);
    for (const name of ["start", "stop", "restart", "logout", "pair"]) {
      assert.equal((await action.POST(request({ phoneNumber: "123" }), params({ action: name }))).status, 403);
    }
    for (const invoke of [
      () => qr.GET(request(), params()),
      () => bot.GET(request(), params()), () => bot.POST(request(), params()),
      () => settings.GET(request(), params()), () => settings.PATCH(request(), params()),
      () => hooks.GET(request(), params()), () => hooks.POST(request(), params()),
      () => hook.PUT(request(), params()), () => hook.DELETE(request(), params()),
      () => hookTest.POST(request(), params()), () => hookLogs.GET(request(), params()),
      ...["add", "remove", "promote", "demote"].map(action =>
        () => group.PUT(request({ action, participants: ["synthetic"] }), params())),
    ]) assert.equal((await invoke()).status, 403);
  }
  assert.deepEqual(calls, []);
}));

test("owner and superadmin retain action, QR, and group management", async () => withOperationalMode(async () => {
  for (const id of ["owner", "admin"]) {
    currentUser = principal(id);
    for (const name of ["start", "stop", "restart", "logout", "pair"]) {
      assert.equal((await action.POST(request({ phoneNumber: "123" }), params({ action: name }))).status, 200);
    }
    assert.equal((await qr.GET(request(), params())).status, 200);
    for (const name of ["add", "remove", "promote", "demote"]) {
      assert.equal((await group.PUT(request({ action: name, participants: ["synthetic"] }), params())).status, 200);
    }
  }
}));

test("owner and superadmin retain webhook and bot management", async () => withOperationalMode(async () => {
  for (const id of ["owner", "admin"]) {
    currentUser = principal(id);
    for (const invoke of [
      () => hooks.GET(request(), params()),
      () => hooks.POST(request({ name: "fixture", url: "https://owner.invalid", events: ["test"] }), params()),
      () => hook.PUT(request(), params()), () => hook.DELETE(request(), params()),
      () => hookLogs.GET(request(), params()), () => hookTest.POST(request(), params()),
      () => bot.GET(request(), params()), () => bot.POST(request(), params()),
      () => settings.GET(request(), params()), () => settings.PATCH(request(), params()),
    ]) assert.equal((await invoke()).status, 200);
  }
}));

test("session detail and list redact shared connection and configuration secrets", async () => withOperationalMode(async () => {
  for (const id of ["reader", "handler", "owner", "admin"]) {
    currentUser = principal(id);
    const body = await (await detail.GET(request(), params())).json();
    const sessions = await apiAuth.getAccessibleSessions(id, currentUser.role);
    const shared = id === "reader" || id === "handler";
    for (const item of [body.data, sessions[0]]) {
      assert.deepEqual(item.config, shared ? null : fixture.config);
      assert.equal(item.botConfig?.removeBgApiKey ?? null, shared ? null : fixture.botConfig.removeBgApiKey);
      assert.equal(item.webhooks.length, shared ? 0 : 1);
    }
    assert.equal(body.data.qr, null);
    assert.equal(sessions[0].qr, shared ? null : fixture.qr);
    assert.equal(body.data.pairingCode, shared ? null : "synthetic-pair");
  }
}));

test("session detail uses the live QR only while the instance is awaiting a scan", async () => withOperationalMode(async () => {
  const previous = liveInstance;
  currentUser = principal("owner");
  try {
    liveInstance = { ...previous, status: "SCAN_QR", qr: "current-live-qr" };
    const scan = await detail.GET(request(), params());
    assert.equal((await scan.json()).data.qr, "current-live-qr");
    liveInstance = { ...previous, status: "CONNECTED", qr: "stale-live-qr" };
    const connected = await detail.GET(request(), params());
    assert.equal((await connected.json()).data.qr, null);
    liveInstance = null;
    const absent = await detail.GET(request(), params());
    assert.equal((await absent.json()).data.qr, null);
  } finally {
    liveInstance = previous;
  }
}));

test("controlled TF-02 session detail reports stopped when its persisted status is stale", async () => {
  const keys = ["WA_AKG_TEST_MODE", "WA_AKG_TF02_WHATSAPP_ENABLED", "WA_AKG_TF02_ACCOUNT_PHONE", "WA_AKG_TF02_CONTACT_PHONE", "NODE_ENV"];
  const previousEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const previousSessionId = fixture.sessionId;
  const previousStatus = fixture.status;
  const previousInstance = liveInstance;
  process.env.WA_AKG_TEST_MODE = "true";
  process.env.WA_AKG_TF02_WHATSAPP_ENABLED = "true";
  process.env.WA_AKG_TF02_ACCOUNT_PHONE = "5511999999999";
  process.env.WA_AKG_TF02_CONTACT_PHONE = "5511888888888";
  process.env.NODE_ENV = "test";
  currentUser = principal("admin");
  liveInstance = null;
  try {
    fixture.sessionId = runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID;
    for (const staleStatus of ["CONNECTED", "SCAN_QR"]) {
      fixture.status = staleStatus;
      const response = await detail.GET(request(), params({ sessionId: fixture.sessionId }));
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.data.status, "STOPPED");
      assert.equal(body.data.hasInstance, false);
      assert.equal(fixture.status, staleStatus);
    }

  } finally {
    for (const key of keys) {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
    fixture.sessionId = previousSessionId;
    fixture.status = previousStatus;
    liveInstance = previousInstance;
  }
});

test("disabled controlled TF-02 detail does not access the WhatsApp instance or claim its status", async () => {
  const previousMode = process.env.WA_AKG_TEST_MODE;
  const previousEnabled = process.env.WA_AKG_TF02_WHATSAPP_ENABLED;
  const previousSessionId = fixture.sessionId;
  process.env.WA_AKG_TEST_MODE = "true";
  process.env.WA_AKG_TF02_WHATSAPP_ENABLED = "false";
  fixture.sessionId = runtimeMode.TF02_SECOND_FRESH_TEST_SESSION_ID;
  currentUser = principal("admin");
  const before = instanceAccessCount;
  try {
    const response = await detail.GET(request(), params({ sessionId: fixture.sessionId }));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.status, "UNKNOWN");
    assert.equal(body.data.hasInstance, null);
    assert.equal(body.data.qr, null);
    assert.equal(body.data.pairingCode, null);
    assert.equal(instanceAccessCount, before);
    assert.throws(() => runtimeMode.assertOperationalMode("whatsapp-instance-access", fixture.sessionId));
  } finally {
    if (previousMode === undefined) delete process.env.WA_AKG_TEST_MODE;
    else process.env.WA_AKG_TEST_MODE = previousMode;
    if (previousEnabled === undefined) delete process.env.WA_AKG_TF02_WHATSAPP_ENABLED;
    else process.env.WA_AKG_TF02_WHATSAPP_ENABLED = previousEnabled;
    fixture.sessionId = previousSessionId;
  }
});

test("actual ownership checks distinguish shared access from administration", async () => {
  for (const id of ["reader", "handler", "owner", "admin"]) {
    currentUser = principal(id);
    assert.equal(await apiAuth.canAccessSession(id, currentUser.role, "external"), true);
    assert.equal(await apiAuth.isSessionOwner(id, currentUser.role, "external"), id === "owner" || id === "admin");
  }
});

test("mark read requires current assigned handler or owner/admin", async () => withOperationalMode(async () => {
  for (const id of ["reader", "handler", "owner", "admin"]) {
    currentUser = principal(id);
    assigned = id === "handler";
    for (const messageIds of [[], ["synthetic-message"]]) {
      const before = calls.length;
      const response = await read.PUT(request({ messageIds }), params());
      assert.equal(response.status, id === "reader" ? 403 : 200);
      assert.equal(calls.length - before, id === "reader" ? 0 : 1);
    }
  }
  currentUser = principal("handler");
  assigned = false;
  assert.equal((await read.PUT(request(), params())).status, 403);
  assigned = true;
  assert.equal((await read.PUT(request(), params({ jid: "other" }))).status, 403);
  revoked = true;
  assert.equal((await read.PUT(request(), params())).status, 403);
  revoked = false;
}));

test("dispatch query excludes legacy shared webhooks before and after revocation", async () => {
  webhookSent.length = 0;
  webhookPending.length = 0;
  try {
    for (const value of [false, true]) {
      revoked = value;
      await dispatchWebhook("external", "connection.update", {});
    }
    await Promise.all(webhookPending);
    assert.deepEqual(webhookSent, ["https://owner.invalid", "https://admin.invalid", "https://owner.invalid", "https://admin.invalid"]);
  } finally {
    revoked = false;
  }
});

test("webhook test failures redact credentials and query from stored logs and errors", async () => {
  webhookLogs.length = 0;
  for (const url of [
    "https://leakuser:leakpassword@example.invalid/path?leakquery#fragment",
    "https://dns-failure.invalid/path?leakquery",
    "https://redirect.invalid/path?leakquery",
  ]) {
    const result = await testWebhook("hook", url);
    assert.equal(result.success, false);
    for (const sensitive of ["leakuser", "leakpassword", "leakquery", "fragment"]) {
      assert.equal(JSON.stringify(result).includes(sensitive), false);
      assert.equal(JSON.stringify(webhookLogs.at(-1)).includes(sensitive), false);
    }
    assert.match(webhookLogs.at(-1).requestUrl, /^https:\/\/[^/?#]+\/path$/);
  }
});
