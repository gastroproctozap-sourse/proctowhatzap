import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { coordinateResponse } from "../../src/modules/whatsapp/ai/coordinator";
import * as attendanceIntro from "../../src/modules/whatsapp/ai/attendance-intro";
import { hasHumanReferral, listActiveHumanReferrals } from "../../src/modules/whatsapp/ai/human-referral-queue";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";
import {
  SYNTHETIC_ATTENDANCE_CONTACT_ID,
  SYNTHETIC_ATTENDANCE_CONTACT_NAME,
  SYNTHETIC_ATTENDANCE_JID,
  SYNTHETIC_ATTENDANCE_MESSAGE_ID,
  SYNTHETIC_ATTENDANCE_MESSAGE_KEY,
  SYNTHETIC_ATTENDANCE_MESSAGE_TEXT,
  SYNTHETIC_ATTENDANCE_SESSION_DB_ID,
  SYNTHETIC_ATTENDANCE_SESSION_ID,
} from "../../src/modules/whatsapp/ai/synthetic-attendance-journal";

type Options = {
  role?: string;
  controlled?: boolean;
  tf02?: boolean;
  hostname?: string;
  sessionStatus?: string;
  accesses?: Array<{ canHandle: boolean; user: { role: string }; userId: string }>;
  journalFailure?: boolean;
  historyKeyFailure?: boolean;
  failNotificationOnce?: boolean;
  attendance?: { state: string; version: number; assignedUserId: string | null };
  guardFails?: boolean;
  sendManuallyOnce?: (input: {
    sessionId: string;
    jid: string;
    idempotencyKey?: string | null;
    beforeSend?: () => Promise<void>;
    send: () => Promise<unknown>;
  }) => Promise<{ duplicate: boolean; result?: unknown }>;
};

const expectedAccesses = [
  { canHandle: true, user: { role: "STAFF" }, userId: "staff-a" },
  { canHandle: true, user: { role: "STAFF" }, userId: "staff-b" },
  { canHandle: false, user: { role: "STAFF" }, userId: "staff-read" },
];

async function createFixtureHarness(
  t: { after: (fn: () => Promise<void>) => void },
  options: Options = {},
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-fixture-action-"));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const journal = new ResponseJournal(root, "synthetic-fixture-action-test-key");
  const state: {
    contact: Record<string, unknown> | null;
    message: Record<string, unknown> | null;
    contactWrites: number;
    messageWrites: number;
    identityReads: number;
    sessionReads: number;
    accessReads: number;
    notificationAttempts: number;
    historyChecks: number;
    sendTextCalls: Array<{ sessionId: string; jid: string; payload: unknown }>;
    guardCalls: string[];
    manualSendCalls: Array<{ idempotencyKey?: string | null; fingerprint?: string }>;
  } = {
    contact: null,
    message: null,
    contactWrites: 0,
    messageWrites: 0,
    identityReads: 0,
    sessionReads: 0,
    accessReads: 0,
    notificationAttempts: 0,
    historyChecks: 0,
    sendTextCalls: [],
    guardCalls: [],
    manualSendCalls: [],
  };
  let notificationFailurePending = options.failNotificationOnce === true;
  const user = { id: "superadmin-test", role: options.role || "SUPERADMIN", authMethod: "session" };
  const session = {
    id: SYNTHETIC_ATTENDANCE_SESSION_DB_ID,
    sessionId: SYNTHETIC_ATTENDANCE_SESSION_ID,
    status: options.sessionStatus || "STOPPED",
    userId: user.id,
    user: { role: "SUPERADMIN" },
  };
  const accesses = options.accesses || expectedAccesses;
  const prisma = {
    $queryRaw: async () => {
      state.identityReads++;
      return [{
        hostname: options.hostname || "hujbb-wk-85911",
        port: "3306",
        databaseName: "whatzap",
        account: "whatzap_app@localhost",
      }];
    },
    session: {
      findUnique: async () => {
        state.sessionReads++;
        return session;
      },
    },
    sessionAccess: {
      findMany: async () => {
        state.accessReads++;
        return accesses;
      },
    },
    $transaction: async (work: (tx: object) => Promise<void>) => work({
      contact: {
        findUnique: async () => state.contact,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          state.contactWrites++;
          state.contact = data;
        },
      },
      message: {
        findMany: async () => state.message ? [state.message] : [],
        create: async ({ data }: { data: Record<string, unknown> }) => {
          state.messageWrites++;
          state.message = data;
        },
      },
    }),
  };
  class ManualSendError extends Error {
    constructor(readonly code: string, message: string) {
      super(message);
      this.name = "ManualSendError";
    }
  }
  const dependencies: Record<string, unknown> = {
    "@/lib/prisma": { prisma },
    "@/modules/whatsapp/chat.service": {
      ChatService: class ChatService {
        static async sendTextMessage(sessionId: string, jid: string, payload: unknown) {
          state.sendTextCalls.push({ sessionId, jid, payload });
          return { key: { id: "synthetic-outgoing-id" } };
        }
      },
    },
    "@/lib/server-action-auth": { getAuthenticatedUserForAction: async () => user },
    "@/lib/api-auth": { canAccessSession: async () => true, isSessionOwner: async () => true },
    "@/modules/whatsapp/ai/manual-send": {
      manualSendFingerprint: () => "synthetic-fingerprint",
      ManualSendError,
      sendManuallyOnce: async (input: {
        sessionId: string;
        jid: string;
        idempotencyKey?: string | null;
        fingerprint?: string;
        send: () => Promise<unknown>;
      }) => {
        state.manualSendCalls.push({ idempotencyKey: input.idempotencyKey, fingerprint: input.fingerprint });
        if (options.sendManuallyOnce) return options.sendManuallyOnce(input);
        throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED");
      },
    },
    "@/modules/whatsapp/ai/attendance-runtime-service": {
      attendanceService: {
        getAttendance: async () => ({
          ok: true,
          value: options.attendance || { state: "AUTOMATED", version: 0, assignedUserId: null },
        }),
      },
      requireAttendanceHistoryProvider: () => {
        state.historyChecks++;
        if (options.historyKeyFailure) throw new Error("ATTENDANCE_HISTORY_KEY_UNAVAILABLE");
      },
    },
    "@/modules/whatsapp/ai/attendance-send-runtime": {
      guardAttendanceSend: async (_principal: unknown, _sessionId: string, _jids: string[], key?: string) => {
        state.guardCalls.push(key ?? "");
        if (options.guardFails) throw new Error("SYNTHETIC_GUARD_DENIED");
      },
    },
    "@/modules/whatsapp/ai/attendance-dto": { attendanceDto: (value: unknown) => value },
    "@/modules/whatsapp/ai/attendance-intro": attendanceIntro,
    "@/modules/whatsapp/ai/attendance-command-handler": {
      changeAttendanceForPrincipal: async () => { throw new Error("UNEXPECTED_ATTENDANCE_TRANSITION"); },
    },
    "@/modules/whatsapp/ai/journal": { createResponseJournal: () => journal },
    "@/modules/whatsapp/ai/human-referral-queue": { hasHumanReferral, listActiveHumanReferrals },
    "@/modules/whatsapp/ai/coordinator": { coordinateResponse },
    "@/modules/whatsapp/ai/synthetic-attendance-journal": {
      createSyntheticAttendanceJournal: async () => {
        if (options.journalFailure) throw new Error("SYNTHETIC_JOURNAL_UNAVAILABLE");
        return journal;
      },
      SYNTHETIC_ATTENDANCE_CONTACT_ID,
      SYNTHETIC_ATTENDANCE_CONTACT_NAME,
      SYNTHETIC_ATTENDANCE_JID,
      SYNTHETIC_ATTENDANCE_MESSAGE_ID,
      SYNTHETIC_ATTENDANCE_MESSAGE_KEY,
      SYNTHETIC_ATTENDANCE_MESSAGE_TEXT,
      SYNTHETIC_ATTENDANCE_SESSION_DB_ID,
      SYNTHETIC_ATTENDANCE_SESSION_ID,
    },
    "@/modules/whatsapp/ai/attendance-command-finalizer": {
      finalizeAttendanceCommand: async () => {},
      getAttendanceFinalizationRecord: async () => null,
      readAttendanceFinalizationRecord: async () => null,
    },
    "@/lib/runtime-mode": {
      isControlledTestMode: () => options.controlled !== false,
      isControlledWhatsAppTestMode: () => options.tf02 === true,
      isControlledWhatsAppTestSession: () => options.tf02 === true,
      controlledWhatsAppTestContactJid: () => null,
      controlledWhatsAppTestReadContactJid: () => null,
    },
    "@/lib/attendance-socket": {
      emitAttendanceUpdate: () => {},
      emitHumanReferralUpdate: () => {
        state.notificationAttempts++;
        if (notificationFailurePending) {
          notificationFailurePending = false;
          throw new Error("SYNTHETIC_QUEUE_UNAVAILABLE");
        }
      },
      removeAttendanceConversationRoom: () => {},
    },
  };
  const filename = new URL("../../src/app/dashboard/chat/actions.ts", import.meta.url);
  const source = await readFile(filename, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = {
    exports: {} as { createAttendanceTestFixture?: () => Promise<unknown> },
  };
  runInNewContext(javascript, {
    module: moduleObject,
    exports: moduleObject.exports,
    require(name: string) {
      if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected action dependency: ${name}`);
      return dependencies[name];
    },
    process,
    console,
    io: {},
  }, { filename: filename.pathname });
  const action = moduleObject.exports.createAttendanceTestFixture;
  if (!action) throw new Error("FIXTURE_ACTION_NOT_EXPORTED");
  return {
    action,
    journal,
    state,
    exports: moduleObject.exports as Record<string, unknown>,
    ManualSendError,
  };
}

test("fixture action fails closed before writes when authorization or target checks fail", async t => {
  const cases: Array<{ name: string; options: Options; error: RegExp }> = [
    { name: "STAFF actor", options: { role: "STAFF" }, error: /Forbidden/ },
    { name: "normal runtime", options: { controlled: false }, error: /CONTROLLED_TEST_MODE_REQUIRED/ },
    { name: "TF-02 mode cannot recreate TF-01B fixture", options: { tf02: true }, error: /TF02_TEST_FIXTURE_CREATION_DISABLED/ },
    { name: "missing history key", options: { historyKeyFailure: true }, error: /ATTENDANCE_HISTORY_KEY_UNAVAILABLE/ },
    { name: "wrong MySQL host", options: { hostname: "other-host" }, error: /ATTENDANCE_DATABASE_IDENTITY_MISMATCH/ },
    { name: "running target session", options: { sessionStatus: "RUNNING" }, error: /APPROVED_SESSION_NOT_STOPPED/ },
    { name: "changed grants", options: { accesses: expectedAccesses.slice(0, 2) }, error: /APPROVED_SESSION_ACCESS_CHANGED/ },
    { name: "journal setup failure", options: { journalFailure: true }, error: /SYNTHETIC_JOURNAL_UNAVAILABLE/ },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async t => {
      const harness = await createFixtureHarness(t, scenario.options);
      await assert.rejects(harness.action(), scenario.error);
      assert.equal(harness.state.contactWrites, 0);
      assert.equal(harness.state.messageWrites, 0);
      if (scenario.name === "missing history key") {
        assert.equal(harness.state.identityReads, 0);
        assert.equal(harness.state.sessionReads, 0);
        assert.equal(harness.state.accessReads, 0);
      }
    });
  }
});

test("fixture action retry reuses the synthetic records after queue notification fails", async t => {
  const harness = await createFixtureHarness(t, { failNotificationOnce: true });
  await assert.rejects(harness.action(), /SYNTHETIC_QUEUE_UNAVAILABLE/);
  assert.equal(harness.state.contactWrites, 1);
  assert.equal(harness.state.messageWrites, 1);
  assert.equal((await harness.journal.listHumanReferrals(SYNTHETIC_ATTENDANCE_SESSION_ID)).length, 1);

  const result = await harness.action() as { ok?: boolean; jid?: string };
  assert.equal(result.ok, true);
  assert.equal(result.jid, SYNTHETIC_ATTENDANCE_JID);
  assert.equal(harness.state.contactWrites, 1);
  assert.equal(harness.state.messageWrites, 1);
  assert.equal(harness.state.notificationAttempts, 2);
  assert.equal((await harness.journal.listHumanReferrals(SYNTHETIC_ATTENDANCE_SESSION_ID)).length, 1);
});

const ATTENDANCE_SESSION = SYNTHETIC_ATTENDANCE_SESSION_ID;
const ATTENDANCE_JID = SYNTHETIC_ATTENDANCE_JID;
const ASSIGNEE = "superadmin-test";

function humanActiveAttendance(assignedUserId: string | null = ASSIGNEE, version = 1) {
  return { state: "HUMAN_ACTIVE", version, assignedUserId };
}

async function seedIntro(
  harness: Awaited<ReturnType<typeof createFixtureHarness>>,
  status: "pending" | "sent" | "unknown",
  attendanceVersion = 1,
) {
  await attendanceIntro.recordAttendanceIntro(harness.journal, {
    sessionId: ATTENDANCE_SESSION,
    jid: ATTENDANCE_JID,
    assignedUserId: ASSIGNEE,
    attendanceVersion,
  });
  if (status === "sent") await attendanceIntro.markAttendanceIntroSent(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
  if (status === "unknown") await attendanceIntro.markAttendanceIntroUnknown(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
}

async function seedOriginalReceipt(
  harness: Awaited<ReturnType<typeof createFixtureHarness>>,
  status: "sending" | "sent" | "unknown",
  attendanceVersion = 1,
) {
  const key = attendanceIntro.attendanceIntroIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, attendanceVersion);
  await harness.journal.write(JSON.stringify(["manual_send", ATTENDANCE_SESSION, key]), {
    status,
    fingerprint: "synthetic-fingerprint",
  });
  return key;
}

type SendAttendanceIntro = (sessionId: string, jid: string) => Promise<{ ok: boolean; error?: string; status?: string; duplicate?: boolean }>;
type RetryAttendanceIntro = (sessionId: string, jid: string, confirmation: { confirmedNotDelivered?: boolean; justification?: string }) => Promise<{ ok: boolean; error?: string; status?: string; duplicate?: boolean }>;

test("sendAttendanceIntro sends { text } payload object and marks intro sent", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => {
      await input.send();
      return { duplicate: false, result: { key: { id: "out-1" } } };
    },
  });
  await seedIntro(harness, "pending");
  const sendIntro = harness.exports.sendAttendanceIntro as SendAttendanceIntro;
  const result = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, "sent");
  assert.equal(harness.state.sendTextCalls.length, 1);
  const call = harness.state.sendTextCalls[0];
  assert.equal(call.sessionId, ATTENDANCE_SESSION);
  assert.equal(call.jid, ATTENDANCE_JID);
  assert.equal(typeof call.payload, "object");
  assert.ok(call.payload !== null && "text" in (call.payload as Record<string, unknown>));
  assert.match((call.payload as { text: string }).text, /recepção da Proctogastro/);
  assert.equal(harness.state.manualSendCalls[0]?.idempotencyKey, attendanceIntro.attendanceIntroIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, 1));
  const record = await attendanceIntro.readAttendanceIntro(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(record?.status, "sent");
});

test("sendAttendanceIntro is forbidden when attendance is not assigned to the caller", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance("someone-else"),
    sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
  });
  await seedIntro(harness, "pending");
  const sendIntro = harness.exports.sendAttendanceIntro as SendAttendanceIntro;
  const result = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(result.ok, false);
  assert.equal(result.error, "FORBIDDEN");
  assert.equal(harness.state.sendTextCalls.length, 0);
  assert.equal(harness.state.manualSendCalls.length, 0);
});

test("retryAttendanceIntro requires explicit confirmation and justification", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
  });
  await seedIntro(harness, "unknown");
  await seedOriginalReceipt(harness, "unknown");
  const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;

  const noConfirm = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, { justification: "patient verified" });
  assert.equal(noConfirm.ok, false);
  assert.equal(noConfirm.error, "CONFIRMATION_REQUIRED");

  const noJustification = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, { confirmedNotDelivered: true });
  assert.equal(noJustification.ok, false);
  assert.equal(noJustification.error, "JUSTIFICATION_REQUIRED");

  assert.equal(harness.state.manualSendCalls.length, 0);
  assert.equal(harness.state.sendTextCalls.length, 0);
});

test("retryAttendanceIntro resends once with derived key and preserves original receipt", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => { await input.beforeSend?.(); await input.send(); return { duplicate: false, result: { key: { id: "out-2" } } }; },
  });
  await seedIntro(harness, "unknown");
  const originalKey = await seedOriginalReceipt(harness, "unknown");
  const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;

  const result = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, {
    confirmedNotDelivered: true,
    justification: "Patient confirmed on WhatsApp that nothing arrived.",
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "sent");

  const retryKey = attendanceIntro.attendanceIntroRetryIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, 1);
  assert.equal(retryKey, originalKey + "-r1");
  assert.equal(harness.state.manualSendCalls.length, 1);
  assert.equal(harness.state.manualSendCalls[0]?.idempotencyKey, retryKey);
  assert.equal(harness.state.guardCalls[0], retryKey);
  assert.equal(harness.state.sendTextCalls.length, 1);
  assert.ok(harness.state.sendTextCalls[0].payload !== null && "text" in (harness.state.sendTextCalls[0].payload as Record<string, unknown>));

  const receipt = await harness.journal.read<{ status: string }>(JSON.stringify(["manual_send", ATTENDANCE_SESSION, originalKey]));
  assert.equal(receipt?.status, "unknown");
  const recovery = await attendanceIntro.readAttendanceIntroRecovery(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID, 1);
  assert.equal(recovery?.status, "sent");
  assert.equal(recovery?.attemptedBy, ASSIGNEE);
  assert.match(recovery?.justification ?? "", /Patient confirmed/);
  const record = await attendanceIntro.readAttendanceIntro(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(record?.status, "sent");
});

test("retryAttendanceIntro blocks when original receipt shows confirmed delivery", async t => {
  for (const receiptStatus of ["sent", "sending"] as const) {
    await t.test(receiptStatus, async t => {
      const harness = await createFixtureHarness(t, {
        attendance: humanActiveAttendance(),
        sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
      });
      await seedIntro(harness, "unknown");
      await seedOriginalReceipt(harness, receiptStatus);
      const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;
      const result = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, {
        confirmedNotDelivered: true,
        justification: "verified",
      });
      assert.equal(result.ok, false);
      assert.equal(result.error, receiptStatus === "sent" ? "DELIVERY_CONFIRMED" : "SEND_RESULT_UNKNOWN");
      assert.equal(harness.state.manualSendCalls.length, 0);
      assert.equal(harness.state.sendTextCalls.length, 0);
    });
  }
});

test("retryAttendanceIntro blocks non-assignee and non-unknown records", async t => {
  const wrongOwner = await createFixtureHarness(t, {
    attendance: humanActiveAttendance("someone-else"),
    sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
  });
  await seedIntro(wrongOwner, "unknown");
  await seedOriginalReceipt(wrongOwner, "unknown");
  const retryWrong = wrongOwner.exports.retryAttendanceIntro as RetryAttendanceIntro;
  const forbidden = await retryWrong(ATTENDANCE_SESSION, ATTENDANCE_JID, {
    confirmedNotDelivered: true,
    justification: "verified",
  });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error, "FORBIDDEN");

  const pendingHarness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
  });
  await seedIntro(pendingHarness, "pending");
  const retryPending = pendingHarness.exports.retryAttendanceIntro as RetryAttendanceIntro;
  const notUnknown = await retryPending(ATTENDANCE_SESSION, ATTENDANCE_JID, {
    confirmedNotDelivered: true,
    justification: "verified",
  });
  assert.equal(notUnknown.ok, false);
  assert.equal(notUnknown.error, "INTRO_NOT_UNKNOWN");
  assert.equal(pendingHarness.state.manualSendCalls.length, 0);
});

test("uncertain retry consumes the single recovery and blocks further attempts", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async () => {
      throw new harness.ManualSendError("SEND_RESULT_UNKNOWN", "uncertain");
    },
  });
  await seedIntro(harness, "unknown");
  await seedOriginalReceipt(harness, "unknown");
  const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;
  const confirmation = { confirmedNotDelivered: true, justification: "verified not delivered" };

  const first = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation);
  assert.equal(first.ok, false);
  assert.equal(first.error, "SEND_RESULT_UNKNOWN");
  const recovery = await attendanceIntro.readAttendanceIntroRecovery(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID, 1);
  assert.equal(recovery?.status, "unknown");
  const record = await attendanceIntro.readAttendanceIntro(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(record?.status, "unknown");

  const second = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation);
  assert.equal(second.ok, false);
  assert.equal(second.error, "RECOVERY_ALREADY_ATTEMPTED");
  assert.equal(harness.state.manualSendCalls.length, 1);
});

test("pre-dispatch failure aborts the claim and allows a later authorized retry", async t => {
  let failOnce = true;
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => {
      if (failOnce) {
        failOnce = false;
        throw new harness.ManualSendError("ATTENDANCE_FORBIDDEN", "guard denied");
      }
      await input.send();
      return { duplicate: false, result: {} };
    },
  });
  await seedIntro(harness, "unknown");
  await seedOriginalReceipt(harness, "unknown");
  const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;
  const confirmation = { confirmedNotDelivered: true, justification: "verified not delivered" };

  const first = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation);
  assert.equal(first.ok, false);
  assert.equal(first.error, "ATTENDANCE_FORBIDDEN");
  const aborted = await attendanceIntro.readAttendanceIntroRecovery(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID, 1);
  assert.equal(aborted?.status, "aborted");
  assert.equal(harness.state.sendTextCalls.length, 0);

  const second = await retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation);
  assert.equal(second.ok, true);
  assert.equal(harness.state.manualSendCalls.length, 2);
  const recovery = await attendanceIntro.readAttendanceIntroRecovery(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID, 1);
  assert.equal(recovery?.status, "sent");
});

test("concurrent retry attempts allow exactly one dispatch", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(),
    sendManuallyOnce: async input => {
      await new Promise(resolve => setTimeout(resolve, 10));
      await input.send();
      return { duplicate: false, result: {} };
    },
  });
  await seedIntro(harness, "unknown");
  await seedOriginalReceipt(harness, "unknown");
  const retry = harness.exports.retryAttendanceIntro as RetryAttendanceIntro;
  const confirmation = { confirmedNotDelivered: true, justification: "verified not delivered" };

  const [a, b] = await Promise.all([
    retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation),
    retry(ATTENDANCE_SESSION, ATTENDANCE_JID, confirmation),
  ]);
  const results = [a, b];
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(results.filter(r => !r.ok && r.error === "RECOVERY_ALREADY_ATTEMPTED").length, 1);
  assert.equal(harness.state.manualSendCalls.length, 1);
  assert.equal(harness.state.sendTextCalls.length, 1);
});

test("new assumption gets its own intro key; stale unknown receipt does not block it", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(ASSIGNEE, 5),
    sendManuallyOnce: async input => {
      await input.beforeSend?.();
      await input.send();
      return { duplicate: false, result: { key: { id: "out-v5" } } };
    },
  });
  // Previous assumption (v1) ended with an uncertain send receipt.
  await seedOriginalReceipt(harness, "unknown", 1);
  await seedIntro(harness, "pending", 5);
  const sendIntro = harness.exports.sendAttendanceIntro as SendAttendanceIntro;

  const result = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(result.ok, true);
  assert.equal(result.status, "sent");
  const expectedKey = attendanceIntro.attendanceIntroIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, 5);
  assert.equal(harness.state.manualSendCalls[0]?.idempotencyKey, expectedKey);
  assert.equal(harness.state.sendTextCalls.length, 1);
  const record = await attendanceIntro.readAttendanceIntro(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(record?.status, "sent");
  assert.equal(record?.attendanceVersion, 5);

  // Same assumption cannot dispatch twice: record is already sent.
  const again = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(harness.state.manualSendCalls.length, 1);
  assert.equal(harness.state.sendTextCalls.length, 1);
});

test("sendAttendanceIntro rejects a record whose attendance version is stale", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(ASSIGNEE, 6),
    sendManuallyOnce: async input => { await input.send(); return { duplicate: false }; },
  });
  await seedIntro(harness, "pending", 5);
  const sendIntro = harness.exports.sendAttendanceIntro as SendAttendanceIntro;
  const result = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(result.ok, false);
  assert.equal(result.error, "INTRO_STALE");
  assert.equal(harness.state.manualSendCalls.length, 0);
});

test("recovery consumed on one assumption does not block a later assumption", async t => {
  const harness = await createFixtureHarness(t, {
    attendance: humanActiveAttendance(ASSIGNEE, 2),
    sendManuallyOnce: async input => {
      await input.beforeSend?.();
      await input.send();
      return { duplicate: false, result: {} };
    },
  });
  // Version 1: unknown intro + consumed recovery (sent).
  await seedIntro(harness, "unknown", 1);
  await seedOriginalReceipt(harness, "unknown", 1);
  await attendanceIntro.claimAttendanceIntroRecovery(harness.journal, {
    sessionId: ATTENDANCE_SESSION,
    jid: ATTENDANCE_JID,
    attendanceVersion: 1,
    attemptedBy: ASSIGNEE,
    justification: "earlier incident",
    idempotencyKey: attendanceIntro.attendanceIntroRetryIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, 1),
  });
  await attendanceIntro.resolveAttendanceIntroRecovery(harness.journal, ATTENDANCE_SESSION, ATTENDANCE_JID, 1, "sent");

  // Version 2 is a brand-new assumption: fresh pending intro, own key space.
  await seedIntro(harness, "pending", 2);
  const sendIntro = harness.exports.sendAttendanceIntro as SendAttendanceIntro;
  const result = await sendIntro(ATTENDANCE_SESSION, ATTENDANCE_JID);
  assert.equal(result.ok, true);
  assert.equal(harness.state.manualSendCalls[0]?.idempotencyKey,
    attendanceIntro.attendanceIntroIdempotencyKey(ATTENDANCE_SESSION, ATTENDANCE_JID, 2));
});
