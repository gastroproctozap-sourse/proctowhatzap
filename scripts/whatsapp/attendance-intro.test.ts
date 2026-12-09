import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  attendanceIntroDisplayName,
  attendanceIntroIdempotencyKey,
  attendanceIntroText,
  markAttendanceIntroSent,
  markAttendanceIntroUnknown,
  readAttendanceIntro,
  recordAttendanceIntro,
  sanitizeAttendanceDisplayName,
} from "../../src/modules/whatsapp/ai/attendance-intro";
import { ResponseJournal } from "../../src/modules/whatsapp/ai/journal";

async function withJournal(t: test.TestContext, fn: (journal: ResponseJournal) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "wa-intro-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await fn(new ResponseJournal(root, "synthetic-intro-secret"));
}

test("attendance intro record lifecycle: pending -> sent", async t => {
  await withJournal(t, async journal => {
    const sessionId = "session-a";
    const jid = "12025550101@s.whatsapp.net";
    assert.equal(await readAttendanceIntro(journal, sessionId, jid), null);

    await recordAttendanceIntro(journal, {
      sessionId,
      jid,
      assignedUserId: "user-1",
      attendanceVersion: 3,
    });
    const pending = await readAttendanceIntro(journal, sessionId, jid);
    assert.equal(pending?.status, "pending");
    assert.equal(pending?.assignedUserId, "user-1");
    assert.equal(pending?.attendanceVersion, 3);

    await markAttendanceIntroSent(journal, sessionId, jid);
    const sent = await readAttendanceIntro(journal, sessionId, jid);
    assert.equal(sent?.status, "sent");
    assert.ok(sent?.sentAt);
  });
});

test("record is idempotent per version and preserves sent state", async t => {
  await withJournal(t, async journal => {
    const sessionId = "session-b";
    const jid = "12025550102@s.whatsapp.net";
    const input = { sessionId, jid, assignedUserId: "user-1", attendanceVersion: 1 };
    await recordAttendanceIntro(journal, input);
    const first = await readAttendanceIntro(journal, sessionId, jid);
    await recordAttendanceIntro(journal, input);
    const second = await readAttendanceIntro(journal, sessionId, jid);
    assert.equal(second?.createdAt, first?.createdAt);

    await markAttendanceIntroSent(journal, sessionId, jid);
    await recordAttendanceIntro(journal, input);
    assert.equal((await readAttendanceIntro(journal, sessionId, jid))?.status, "sent");

    // A new assumption (new attendance version) resets to pending.
    await recordAttendanceIntro(journal, { ...input, attendanceVersion: 2 });
    const reset = await readAttendanceIntro(journal, sessionId, jid);
    assert.equal(reset?.status, "pending");
    assert.equal(reset?.attendanceVersion, 2);
  });
});

test("unknown state blocks automatic resend and is not overwritten", async t => {
  await withJournal(t, async journal => {
    const sessionId = "session-c";
    const jid = "12025550103@s.whatsapp.net";
    await recordAttendanceIntro(journal, {
      sessionId,
      jid,
      assignedUserId: "user-1",
      attendanceVersion: 1,
    });
    await markAttendanceIntroUnknown(journal, sessionId, jid);
    assert.equal((await readAttendanceIntro(journal, sessionId, jid))?.status, "unknown");
    await markAttendanceIntroSent(journal, sessionId, jid);
    assert.equal((await readAttendanceIntro(journal, sessionId, jid))?.status, "unknown");
  });
});

test("intro text uses real display name and never invents one", async t => {
  assert.equal(
    attendanceIntroText("Maria Silva"),
    "Olá! Sou Maria Silva, da recepção da Proctogastro. Vou continuar seu atendimento. Como posso ajudar?",
  );
  assert.equal(
    attendanceIntroText(null),
    "Olá! Sou da recepção da Proctogastro. Vou continuar seu atendimento. Como posso ajudar?",
  );
  assert.equal(attendanceIntroDisplayName({ name: "  Ana  ", email: "ana@x.com" }), "Ana");
  assert.equal(attendanceIntroDisplayName({ name: null, email: "joao.silva@x.com" }), "joao.silva");
  assert.equal(attendanceIntroDisplayName({ name: "", email: "" }), null);
});

test("display name sanitizer strips control characters and caps length", () => {
  assert.equal(sanitizeAttendanceDisplayName("Ma\x00ri\x1f a"), "Ma ri a");
  assert.equal(sanitizeAttendanceDisplayName("   "), null);
  assert.equal(sanitizeAttendanceDisplayName(null), null);
  assert.ok((sanitizeAttendanceDisplayName("x".repeat(200)) ?? "").length <= 60);
});

test("intro idempotency key is stable and transport-safe", () => {
  const key = attendanceIntroIdempotencyKey("session-d", "12025550104@s.whatsapp.net", 1);
  assert.match(key, /^[A-Za-z0-9._:-]{8,128}$/);
  assert.equal(key, attendanceIntroIdempotencyKey("session-d", "12025550104@s.whatsapp.net", 1));
  assert.notEqual(key, attendanceIntroIdempotencyKey("session-d", "12025550105@s.whatsapp.net", 1));
});

test("recovery idempotency key is derived, stable and transport-safe", async () => {
  const { attendanceIntroRetryIdempotencyKey } = await import("../../src/modules/whatsapp/ai/attendance-intro");
  const base = attendanceIntroIdempotencyKey("session-r", "12025550106@s.whatsapp.net", 3);
  const retry = attendanceIntroRetryIdempotencyKey("session-r", "12025550106@s.whatsapp.net", 3);
  assert.equal(retry, base + "-r1");
  assert.match(retry, /^[A-Za-z0-9._:-]{8,128}$/);
  assert.equal(retry, attendanceIntroRetryIdempotencyKey("session-r", "12025550106@s.whatsapp.net", 3));
  assert.notEqual(retry, attendanceIntroRetryIdempotencyKey("session-r", "12025550107@s.whatsapp.net", 3));
  // Each attendance version owns an isolated key space.
  assert.notEqual(
    base,
    attendanceIntroIdempotencyKey("session-r", "12025550106@s.whatsapp.net", 4),
  );
  assert.notEqual(
    retry,
    attendanceIntroRetryIdempotencyKey("session-r", "12025550106@s.whatsapp.net", 4),
  );
});

test("recovery claim is single-slot, concurrency-safe and audit-preserving", async t => {
  const {
    claimAttendanceIntroRecovery,
    readAttendanceIntroRecovery,
    resolveAttendanceIntroRecovery,
    markAttendanceIntroRetrySent,
  } = await import("../../src/modules/whatsapp/ai/attendance-intro");
  await withJournal(t, async journal => {
    const sessionId = "session-rec";
    const jid = "12025550108@s.whatsapp.net";
    await recordAttendanceIntro(journal, { sessionId, jid, assignedUserId: "user-1", attendanceVersion: 1 });
    await markAttendanceIntroUnknown(journal, sessionId, jid);
    const before = await readAttendanceIntro(journal, sessionId, jid);

    const claimInput = {
      sessionId,
      jid,
      attendanceVersion: 1,
      attemptedBy: "user-1",
      justification: "patient confirmed non-delivery",
      idempotencyKey: "intro-x-r1",
    };
    const [a, b] = await Promise.all([
      claimAttendanceIntroRecovery(journal, claimInput),
      claimAttendanceIntroRecovery(journal, claimInput),
    ]);
    assert.equal([a.claimed, b.claimed].filter(Boolean).length, 1);
    const inProgress = await readAttendanceIntroRecovery(journal, sessionId, jid, 1);
    assert.equal(inProgress?.status, "in_progress");
    assert.equal(inProgress?.attemptedBy, "user-1");
    assert.equal(inProgress?.justification, "patient confirmed non-delivery");

    // A resolved "sent" recovery permanently closes the slot.
    await resolveAttendanceIntroRecovery(journal, sessionId, jid, 1, "sent");
    const blocked = await claimAttendanceIntroRecovery(journal, claimInput);
    assert.equal(blocked.claimed, false);
    assert.equal(blocked.recovery?.status, "sent");

    await markAttendanceIntroRetrySent(journal, sessionId, jid);
    const after = await readAttendanceIntro(journal, sessionId, jid);
    assert.equal(after?.status, "sent");
    assert.equal(after?.assignedUserId, before?.assignedUserId);
    assert.equal(after?.attendanceVersion, before?.attendanceVersion);
    assert.equal(after?.createdAt, before?.createdAt);
  });
});

test("uncertain recovery blocks retries; aborted recovery can be reclaimed", async t => {
  const {
    claimAttendanceIntroRecovery,
    readAttendanceIntroRecovery,
    resolveAttendanceIntroRecovery,
  } = await import("../../src/modules/whatsapp/ai/attendance-intro");
  await withJournal(t, async journal => {
    const sessionId = "session-rec2";
    const jid = "12025550109@s.whatsapp.net";
    const input = {
      sessionId,
      jid,
      attendanceVersion: 1,
      attemptedBy: "user-1",
      justification: "verified",
      idempotencyKey: "intro-y-r1",
    };

    await claimAttendanceIntroRecovery(journal, input);
    await resolveAttendanceIntroRecovery(journal, sessionId, jid, 1, "unknown");
    const blocked = await claimAttendanceIntroRecovery(journal, input);
    assert.equal(blocked.claimed, false);
    assert.equal(blocked.recovery?.status, "unknown");

    // A second, independent incident record can still be claimed after abort.
    const jid2 = "12025550110@s.whatsapp.net";
    const input2 = { ...input, jid: jid2, idempotencyKey: "intro-z-r1" };
    await claimAttendanceIntroRecovery(journal, input2);
    await resolveAttendanceIntroRecovery(journal, sessionId, jid2, 1, "aborted");
    const reclaim = await claimAttendanceIntroRecovery(journal, input2);
    assert.equal(reclaim.claimed, true);
    assert.equal((await readAttendanceIntroRecovery(journal, sessionId, jid2, 1))?.status, "in_progress");

    // A consumed recovery on version 1 does not block version 2 of the same chat.
    const v2 = { ...input, attendanceVersion: 2, idempotencyKey: "intro-y2-r1" };
    const claimV2 = await claimAttendanceIntroRecovery(journal, v2);
    assert.equal(claimV2.claimed, true);
    assert.equal((await readAttendanceIntroRecovery(journal, sessionId, jid, 2))?.status, "in_progress");
    assert.equal((await readAttendanceIntroRecovery(journal, sessionId, jid, 1))?.status, "unknown");
  });
});
