import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  SCENARIO_NAMES, pendingScenarioResults, assertDeclaredLabConditions, assertTransitionEvidence,
  assertUnchangedAttendance, assertReplayEvidence, assertCasEvidence, assertHistoryHmac,
  assertAuditEvent, assertDeniedEvidence, assertSessionIsolation, assertRestartEvidence, assertNoRealSend,
  assertPrincipalAccess, assertHumanRequestEvidence,
} from "./wa-akg-browser-evidence.mjs";

const before = { sessionId: "session-a", jid: "15550100101@s.whatsapp.net", state: "AUTOMATED", assignedUserId: null, version: 0 };
const after = { ...before, state: "HUMAN_ACTIVE", assignedUserId: "user-a", version: 1 };
const safeError = /^Error: BROWSER_LAB_EVIDENCE:[A-Z_]+$/;

test("scenario list starts blocked and contains exactly the requested twenty", () => {
  assert.equal(SCENARIO_NAMES.length, 20);
  assert.equal(new Set(SCENARIO_NAMES).size, 20);
  assert.ok(pendingScenarioResults().every(item => item.status === "blocked"));
});

test("declared conditions require every field but do not constitute preflight", () => {
  const config = { origin: "http://127.0.0.1:3000", sessionId: before.sessionId, phone: "15550100101" };
  const report = { origin: config.origin, database: "wa_akg_homolog", databaseHost: "127.0.0.1",
    databasePort: 3306, databaseUser: "wa_akg_lab@127.0.0.1", serverDatabaseVerified: true,
    realCredentialsAndActions: true, browserFixtureDisabled: true, externalNetworkBlocked: true,
    syntheticFixturesVerified: true, transport: "fake", realWhatsAppDisabled: true,
    sessionId: before.sessionId, jid: before.jid };
  assert.doesNotThrow(() => assertDeclaredLabConditions(report, config));
  for (const [key, value] of Object.entries(report)) {
    const invalid = typeof value === "boolean" ? false : null;
    assert.throws(() => assertDeclaredLabConditions({ ...report, [key]: invalid }, config), safeError);
  }
});

test("transition assertions reject wrong assignment, conversation or version", () => {
  assert.doesNotThrow(() => assertTransitionEvidence(before, after, { type: "assume", actorId: "user-a" }));
  assert.throws(() => assertTransitionEvidence(before, { ...after, version: 2 }, { type: "assume", actorId: "user-a" }), safeError);
  assert.throws(() => assertTransitionEvidence(before, { ...after, assignedUserId: "user-b" }, { type: "assume", actorId: "user-a" }), safeError);
  assert.throws(() => assertTransitionEvidence(before, { ...after, jid: "different" }, { type: "assume", actorId: "user-a" }), safeError);
  const transferred = { ...after, assignedUserId: "user-b", version: 2 };
  assert.doesNotThrow(() => assertTransitionEvidence(after, transferred, { type: "transfer", actorId: "user-a", targetUserId: "user-b" }));
  assert.throws(() => assertTransitionEvidence(after, transferred, { type: "transfer", actorId: "user-a", targetUserId: "user-a" }), safeError);
  const released = { ...transferred, state: "AUTOMATED", assignedUserId: null, version: 3 };
  assert.doesNotThrow(() => assertTransitionEvidence(transferred, released, { type: "release", actorId: "user-b" }));
  assert.throws(() => assertUnchangedAttendance(after, released), safeError);
});

test("replay and CAS require exact results, durable state and event counts", () => {
  const value = { state: after.state, assignedUserId: after.assignedUserId, version: after.version };
  const replay = { first: { ok: true, duplicate: false, value }, replay: { ok: true, duplicate: true, value },
    before: after, after: { ...after }, eventsBefore: 1, eventsAfter: 1 };
  assert.doesNotThrow(() => assertReplayEvidence(replay));
  assert.throws(() => assertReplayEvidence({ ...replay, eventsAfter: 2 }), safeError);
  assert.throws(() => assertReplayEvidence({ ...replay, replay: { ...replay.replay, duplicate: false } }), safeError);
  const cas = { before, after, results: [replay.first, { ok: false, error: "VERSION_CONFLICT" }], eventsBefore: 0, eventsAfter: 1 };
  assert.doesNotThrow(() => assertCasEvidence(cas));
  assert.throws(() => assertCasEvidence({ ...cas, results: [replay.first, replay.first] }), safeError);
  assert.throws(() => assertCasEvidence({ ...cas, eventsAfter: 2 }), safeError);
});

test("history HMAC checks exact key version, identity and digest", () => {
  const key = Buffer.alloc(32, 7), keyVersion = 2, sessionId = "internal-session", jid = before.jid;
  const v = Buffer.alloc(4), len = Buffer.alloc(4);
  v.writeUInt32BE(keyVersion); len.writeUInt32BE(Buffer.byteLength(sessionId));
  const hash = createHmac("sha256", key).update("WA-AKG:attendance-conversation:v1\0").update(v).update(len).update(sessionId).update(jid).digest();
  const row = { attendanceId: "attendance", sessionIdSnapshot: sessionId, sessionOwnerIdSnapshot: "owner", conversationHashKeyVersion: keyVersion, conversationHash: hash };
  const evidence = { row, sessionId, jid, key, keyVersion, attendanceId: "attendance", ownerId: "owner" };
  assert.doesNotThrow(() => assertHistoryHmac(evidence));
  assert.throws(() => assertHistoryHmac({ ...evidence, jid: "other" }), safeError);
  assert.throws(() => assertHistoryHmac({ ...evidence, keyVersion: 3 }), safeError);
  assert.throws(() => assertHistoryHmac({ ...evidence, row: { ...row, conversationHash: Buffer.alloc(32) } }), safeError);
});

test("audit, denial, restart, isolation and real-send checks fail closed", () => {
  const row = { attendanceId: "a", type: "ASSUMED", actorType: "USER", actorId: "user-a",
    previousState: before.state, state: after.state, previousAssigneeId: null,
    assigneeId: "user-a", version: 1, idempotencyKey: "test-key" };
  const audit = { row, before, after, type: "ASSUMED", actorId: "user-a", attendanceId: "a", idempotencyKey: "test-key" };
  assert.doesNotThrow(() => assertAuditEvent(audit));
  assert.throws(() => assertAuditEvent({ ...audit, row: { ...row, actorId: "other" } }), safeError);
  const denied = { read: { ok: false, error: "FORBIDDEN" }, send: { ok: false, error: "FORBIDDEN" } };
  assert.doesNotThrow(() => assertDeniedEvidence(denied));
  assert.throws(() => assertDeniedEvidence({ ...denied, send: { ok: true } }), safeError);
  const other = { ...before, sessionId: "session-b" };
  const isolation = { changedBefore: before, changedAfter: after, isolatedBefore: other, isolatedAfter: { ...other } };
  assert.doesNotThrow(() => assertSessionIsolation(isolation));
  assert.throws(() => assertSessionIsolation({ ...isolation, isolatedAfter: { ...other, version: 1 } }), safeError);
  const restart = { before, after: { ...before }, processBefore: "instance-a", processAfter: "instance-b" };
  assert.doesNotThrow(() => assertRestartEvidence(restart));
  assert.throws(() => assertRestartEvidence({ ...restart, processAfter: "instance-a" }), safeError);
  const send = { realSendCount: 0, outboundTransportBlocked: true, observationId: "run" };
  assert.doesNotThrow(() => assertNoRealSend({ before: send, after: { ...send } }));
  assert.throws(() => assertNoRealSend({ before: send, after: { ...send, realSendCount: 1 } }), safeError);
});

test("principal and referral evidence is matched to the specific conversation", () => {
  const session = { externalId: after.sessionId, ownerId: "owner" };
  const result = { ok: true, value: { state: after.state, assignedUserId: after.assignedUserId, version: 1, canSend: true } };
  const handler = { identity: { id: "user-a", role: "STAFF" }, session,
    access: { userId: "user-a", sessionId: after.sessionId, canHandle: true },
    attendance: after, result, relationship: "handler", canSend: true };
  assert.doesNotThrow(() => assertPrincipalAccess(handler));
  assert.throws(() => assertPrincipalAccess({ ...handler, access: { ...handler.access, canHandle: false } }), safeError);
  assert.doesNotThrow(() => assertPrincipalAccess({ ...handler, identity: { id: "owner", role: "OWNER" }, relationship: "owner" }));
  assert.throws(() => assertPrincipalAccess({ ...handler, identity: { id: "wrong", role: "OWNER" }, relationship: "owner" }), safeError);
  assert.doesNotThrow(() => assertPrincipalAccess({ ...handler, identity: { id: "admin", role: "SUPERADMIN" }, relationship: "superadmin" }));
  const referral = { sessionId: after.sessionId, jid: after.jid, messageId: "message-a" };
  const receipt = { ...referral, status: "human", decision: "human_request" };
  const evidence = { sessionId: after.sessionId, jid: after.jid, referral, receipt };
  assert.doesNotThrow(() => assertHumanRequestEvidence(evidence));
  assert.throws(() => assertHumanRequestEvidence({ ...evidence, receipt: { ...receipt, messageId: "other" } }), safeError);
});
