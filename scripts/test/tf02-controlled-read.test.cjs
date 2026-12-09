/* eslint-disable @typescript-eslint/no-require-imports -- Dependencies are intercepted before loading server actions. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

process.env.NODE_ENV = "test";
process.env.WA_AKG_TEST_MODE = "true";
process.env.WA_AKG_TF02_WHATSAPP_ENABLED = "false";
process.env.WA_AKG_TF02_ACCOUNT_PHONE = "5511000000001";
process.env.WA_AKG_TF02_CONTACT_PHONE = "5511000000002";
const runtime = require("../../src/lib/runtime-mode.ts");
const sessionId = runtime.TF02_SECOND_FRESH_TEST_SESSION_ID;
const allowedJid = runtime.controlledWhatsAppTestReadContactJid(sessionId);
const calls = [];
let user = { id: "admin", role: "SUPERADMIN" };
let canAccess = true;
let accesses = [
  { canHandle: true, user: { role: "STAFF", email: "tf01a.staff-a@example.test" } },
  { canHandle: true, user: { role: "STAFF", email: "tf01a.staff-b@example.test" } },
];
let databaseMatches = true;

const stubs = {
  "@/lib/prisma": { prisma: {
    $queryRaw: async () => databaseMatches ? [{ hostname: "hujbb-wk-85911", port: "3306", databaseName: "whatzap", account: "whatzap_app@localhost" }] : [],
    session: { findUnique: async () => ({ id: "db-session", sessionId, user: { role: "SUPERADMIN" } }) },
    sessionAccess: { findMany: async () => accesses },
  } },
  "@/modules/whatsapp/chat.service": { ChatService: {
    getChatsList: async (...args) => { calls.push(["list", ...args]); return [{ jid: allowedJid }]; },
    getMessages: async (...args) => { calls.push(["messages", ...args]); return { messages: [], hasMore: false }; },
  } },
  "@/lib/server-action-auth": { getAuthenticatedUserForAction: async () => user },
  "@/lib/api-auth": { canAccessSession: async () => canAccess },
  "@/lib/runtime-mode": runtime,
  "@/modules/whatsapp/ai/attendance-runtime-service": { attendanceService: {
    getAttendance: async () => ({ ok: true, value: { state: "AUTOMATED", assignedUserId: null, version: 1 } }),
  } },
  "@/modules/whatsapp/ai/attendance-dto": { attendanceDto: value => value },
  "@/modules/whatsapp/ai/human-referral-queue": { hasHumanReferral: async () => false },
  "@/modules/whatsapp/ai/synthetic-attendance-journal": {
    createControlledWhatsAppTestReadJournal: async () => ({}),
    SYNTHETIC_ATTENDANCE_SESSION_ID: "synthetic",
  },
  "@/modules/whatsapp/ai/manual-send": {
    ManualSendError: class ManualSendError extends Error {},
    manualSendFingerprint: () => "fingerprint",
    sendManuallyOnce: async () => { calls.push(["send"]); },
  },
  "@/modules/whatsapp/ai/attendance-send-runtime": {},
  "@/modules/whatsapp/ai/attendance-command-handler": {},
  "@/modules/whatsapp/ai/journal": {},
  "@/modules/whatsapp/ai/coordinator": {},
  "@/modules/whatsapp/ai/attendance-command-finalizer": {},
  "@/lib/attendance-socket": {},
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (Object.hasOwn(stubs, request)) return stubs[request];
  return originalLoad.call(this, request, parent, isMain);
};
const actions = require("../../src/app/dashboard/chat/actions.ts");

test("disabled TF-02 runtime allows only scoped persisted reads and disables actions", async () => {
  calls.length = 0;
  assert.equal((await actions.getChatsStatus(sessionId))[0].jid, allowedJid);
  assert.deepEqual(calls[0], ["list", "db-session", 50, undefined, undefined, [allowedJid], true]);
  await actions.getChatMessages(sessionId, allowedJid);
  assert.deepEqual(calls[1], ["messages", "db-session", allowedJid, 50, undefined, true]);
  const status = await actions.getAttendanceStatus(sessionId, allowedJid);
  assert.equal(status.ok, true);
  assert.equal(status.value.canSend, false);
  assert.equal(status.value.canManageAttendance, false);
  await assert.rejects(actions.sendChatMessage(sessionId, allowedJid, "test", "synthetic-key"), /ATTENDANCE_FIXTURE_SCOPE/);
  assert.equal(calls.some(call => call[0] === "send"), false);
});

test("read rejects another contact, session, user, access, or database", async () => {
  await assert.rejects(actions.getChatMessages(sessionId, "third-party@s.whatsapp.net"), /ATTENDANCE_FIXTURE_SCOPE/);
  await assert.rejects(actions.getChatsStatus("other-session"), /ATTENDANCE_FIXTURE_SCOPE/);
  user = { id: "staff", role: "STAFF" };
  await assert.rejects(actions.getChatsStatus(sessionId), /ATTENDANCE_FIXTURE_SCOPE/);
  user = { id: "admin", role: "SUPERADMIN" };
  canAccess = false;
  await assert.rejects(actions.getChatsStatus(sessionId), /Forbidden/);
  canAccess = true;
  accesses = [];
  await assert.rejects(actions.getChatsStatus(sessionId), /TF02_TEST_SESSION_ACCESS_MISMATCH/);
  accesses = [
    { canHandle: true, user: { role: "STAFF", email: "tf01a.staff-a@example.test" } },
    { canHandle: true, user: { role: "STAFF", email: "tf01a.staff-b@example.test" } },
  ];
  databaseMatches = false;
  await assert.rejects(actions.getChatsStatus(sessionId), /ATTENDANCE_DATABASE_IDENTITY_MISMATCH/);
});

test("read configuration never enables WhatsApp operational access", () => {
  assert.equal(runtime.isControlledWhatsAppTestMode(), false);
  assert.throws(() => runtime.assertOperationalMode("startWhatsAppSession", sessionId));
  assert.throws(() => runtime.assertOperationalMode("manual-text-send", sessionId));
  assert.equal(runtime.controlledWhatsAppTestReadContactJid("other-session"), null);
  process.env.WA_AKG_TF02_CONTACT_PHONE = "";
  assert.equal(runtime.controlledWhatsAppTestReadContactJid(sessionId), null);
});
