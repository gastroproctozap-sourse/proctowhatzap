import { createHmac, timingSafeEqual } from "node:crypto";

// All inputs must come from the live lab verifier, not browser fixtures.
// These functions only assert supplied evidence; they do not prove its provenance.
function check(value, code) {
  if (!value) throw new Error(`BROWSER_LAB_EVIDENCE:${code}`);
}

function version(value) {
  check(Number.isSafeInteger(value) && value >= 0, "VERSION");
  return value;
}

function snapshot(value) {
  check(value && typeof value === "object", "SNAPSHOT");
  check(typeof value.sessionId === "string" && value.sessionId.length > 0, "SESSION");
  check(typeof value.jid === "string" && value.jid.length > 0, "JID");
  check(value.state === "AUTOMATED" || value.state === "HUMAN_ACTIVE", "STATE");
  check(value.state === "AUTOMATED" ? value.assignedUserId === null :
    typeof value.assignedUserId === "string" && value.assignedUserId.length > 0, "ASSIGNEE");
  version(value.version);
}

// Shape-checking a declaration is not a preflight or proof of its provenance.
export function assertDeclaredLabConditions(report, config) {
  check(report && report.origin === config.origin && report.database === "wa_akg_homolog" &&
    report.databaseHost === "127.0.0.1" && report.databasePort === 3306 &&
    report.databaseUser === "wa_akg_lab@127.0.0.1" && report.serverDatabaseVerified === true &&
    report.realCredentialsAndActions === true && report.browserFixtureDisabled === true &&
    report.externalNetworkBlocked === true && report.syntheticFixturesVerified === true &&
    report.transport === "fake" && report.realWhatsAppDisabled === true &&
    report.sessionId === config.sessionId && report.jid === `${config.phone}@s.whatsapp.net`,
  "PREFLIGHT");
}

export function assertTransitionEvidence(before, after, { type, actorId, targetUserId } = {}) {
  snapshot(before);
  snapshot(after);
  check(before.sessionId === after.sessionId && before.jid === after.jid, "CONVERSATION_CHANGED");
  check(after.version === before.version + 1, "TRANSITION_VERSION");
  check(typeof actorId === "string" && actorId.length > 0, "ACTOR");
  if (type === "assume") {
    check(before.state === "AUTOMATED" && after.state === "HUMAN_ACTIVE" && after.assignedUserId === actorId, "ASSUME");
  } else if (type === "transfer") {
    check(before.state === "HUMAN_ACTIVE" && typeof targetUserId === "string" && targetUserId.length > 0 &&
      targetUserId !== before.assignedUserId && after.state === "HUMAN_ACTIVE" &&
      after.assignedUserId === targetUserId, "TRANSFER");
  } else if (type === "release") {
    check(before.state === "HUMAN_ACTIVE" && after.state === "AUTOMATED" && after.assignedUserId === null, "RELEASE");
  } else check(false, "TRANSITION_TYPE");
}

export function assertUnchangedAttendance(before, after) {
  snapshot(before);
  snapshot(after);
  for (const key of ["sessionId", "jid", "state", "assignedUserId", "version"]) {
    check(before[key] === after[key], "ATTENDANCE_CHANGED");
  }
}

export function assertReplayEvidence({ first, replay, before, after, eventsBefore, eventsAfter }) {
  check(first?.ok === true && first.duplicate === false && replay?.ok === true && replay.duplicate === true, "REPLAY_RESULT");
  snapshot(before);
  snapshot(after);
  assertUnchangedAttendance(before, after);
  check(Number.isSafeInteger(eventsBefore) && eventsBefore > 0 && eventsAfter === eventsBefore, "REPLAY_EVENT_COUNT");
  for (const key of ["state", "assignedUserId", "version"]) {
    check(first.value?.[key] === before[key] && replay.value?.[key] === before[key], "REPLAY_VALUE");
  }
}

export function assertCasEvidence({ before, after, results, eventsBefore, eventsAfter }) {
  snapshot(before);
  snapshot(after);
  check(before.sessionId === after.sessionId && before.jid === after.jid, "CONVERSATION_CHANGED");
  check(after.version === before.version + 1, "CAS_VERSION");
  check(Array.isArray(results) && results.length === 2, "CAS_RESULTS");
  check(results.filter(result => result?.ok === true && result.duplicate === false).length === 1 &&
    results.filter(result => result?.ok === false && result.error === "VERSION_CONFLICT").length === 1, "CAS_OUTCOME");
  const winner = results.find(result => result.ok === true);
  for (const key of ["state", "assignedUserId", "version"]) check(winner.value?.[key] === after[key], "CAS_VALUE");
  check(Number.isSafeInteger(eventsBefore) && eventsBefore >= 0 && eventsAfter === eventsBefore + 1, "CAS_EVENT_COUNT");
}

export function assertHistoryHmac({ row, sessionId, jid, key, keyVersion, attendanceId, ownerId }) {
  check(row && typeof sessionId === "string" && sessionId.length > 0 && typeof jid === "string" && jid.length > 0 &&
    typeof attendanceId === "string" && attendanceId.length > 0 && typeof ownerId === "string" && ownerId.length > 0 &&
    key instanceof Uint8Array && key.byteLength >= 32 && Number.isInteger(keyVersion) && keyVersion > 0 &&
    keyVersion <= 2147483647, "HMAC_INPUT");
  check(row.attendanceId === attendanceId && row.sessionIdSnapshot === sessionId &&
    row.sessionOwnerIdSnapshot === ownerId && row.conversationHashKeyVersion === keyVersion &&
    row.conversationHash instanceof Uint8Array && row.conversationHash.byteLength === 32, "HMAC_ROW");
  const id = Buffer.from(sessionId);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(id.length);
  const keyVersionBytes = Buffer.alloc(4);
  keyVersionBytes.writeUInt32BE(keyVersion);
  const expected = createHmac("sha256", key).update("WA-AKG:attendance-conversation:v1\0")
    .update(keyVersionBytes).update(length).update(id).update(jid).digest();
  check(timingSafeEqual(Buffer.from(row.conversationHash), expected), "HMAC_MISMATCH");
}

export function assertAuditEvent({ row, before, after, type, actorId, attendanceId, idempotencyKey }) {
  snapshot(before);
  snapshot(after);
  check(row && typeof attendanceId === "string" && attendanceId.length > 0 &&
    typeof idempotencyKey === "string" && idempotencyKey.length > 0 &&
    ["ASSUMED", "TRANSFERRED", "RELEASED"].includes(type) &&
    typeof actorId === "string" && actorId.length > 0 &&
    row.attendanceId === attendanceId && row.type === type && row.actorType === "USER" && row.actorId === actorId &&
    row.previousState === before.state && row.state === after.state &&
    row.previousAssigneeId === before.assignedUserId && row.assigneeId === after.assignedUserId &&
    row.version === after.version && row.idempotencyKey === idempotencyKey &&
    after.version === before.version + 1 && after.sessionId === before.sessionId && after.jid === before.jid,
  "AUDIT_EVENT");
}

export function assertDeniedEvidence({ read, send }) {
  check(read?.ok === false && read.error === "FORBIDDEN" &&
    send?.ok === false && send.error === "FORBIDDEN", "DENIED");
}

export function assertPrincipalAccess({ identity, session, access, attendance, result, relationship, canSend }) {
  snapshot(attendance);
  check(identity && typeof identity.id === "string" && identity.id.length > 0 &&
    session && session.externalId === attendance.sessionId && typeof session.ownerId === "string", "PRINCIPAL");
  if (relationship === "owner") {
    check(identity.role === "OWNER" && identity.id === session.ownerId, "OWNER");
  } else if (relationship === "superadmin") {
    check(identity.role === "SUPERADMIN", "SUPERADMIN");
  } else if (relationship === "handler") {
    check(identity.role === "STAFF" && identity.id !== session.ownerId &&
      access?.userId === identity.id && access?.sessionId === session.externalId &&
      access.canHandle === true && attendance.state === "HUMAN_ACTIVE" &&
      attendance.assignedUserId === identity.id, "HANDLER");
  } else check(false, "RELATIONSHIP");
  check(typeof canSend === "boolean" && result?.ok === true && result.value?.canSend === canSend, "ACCESS_RESULT");
  for (const key of ["state", "assignedUserId", "version"]) {
    check(result.value[key] === attendance[key], "ACCESS_VALUE");
  }
}

export function assertHumanRequestEvidence({ sessionId, jid, referral, receipt }) {
  check(typeof sessionId === "string" && sessionId.length > 0 &&
    typeof jid === "string" && jid.length > 0 &&
    referral?.sessionId === sessionId && referral.jid === jid &&
    typeof referral.messageId === "string" && referral.messageId.length > 0 &&
    receipt?.sessionId === sessionId && receipt.jid === jid &&
    receipt.messageId === referral.messageId && receipt.status === "human" &&
    receipt.decision === "human_request", "HUMAN_REQUEST");
}

export function assertSessionIsolation({ changedBefore, changedAfter, isolatedBefore, isolatedAfter }) {
  snapshot(changedBefore);
  snapshot(changedAfter);
  snapshot(isolatedBefore);
  snapshot(isolatedAfter);
  check(changedBefore.sessionId !== isolatedBefore.sessionId &&
    changedBefore.jid === isolatedBefore.jid &&
    changedAfter.sessionId === changedBefore.sessionId && changedAfter.jid === changedBefore.jid &&
    changedAfter.version === changedBefore.version + 1, "ISOLATION_TARGET");
  assertUnchangedAttendance(isolatedBefore, isolatedAfter);
}

export function assertRestartEvidence({ before, after, processBefore, processAfter }) {
  check(typeof processBefore === "string" && processBefore.length > 0 &&
    typeof processAfter === "string" && processAfter.length > 0 && processBefore !== processAfter, "RESTART");
  assertUnchangedAttendance(before, after);
}

export function assertNoRealSend({ before, after }) {
  check(before?.realSendCount === 0 && after?.realSendCount === 0 &&
    before?.outboundTransportBlocked === true && after?.outboundTransportBlocked === true &&
    before?.observationId && before.observationId === after?.observationId, "REAL_SEND");
}

export const SCENARIO_NAMES = Object.freeze([
  "login-identidade", "owner-superadmin", "handler-can-handle", "fila-human-request",
  "assumir", "persistencia", "transferencia", "handler-anterior-perde-acesso",
  "handler-atual-visualiza-responde", "liberar", "reload", "reinicio",
  "socket-sem-reload", "reconexao-reautorizacao", "revogacao-leitura-envio",
  "auditoria-hmac", "replay-idempotente", "concorrencia-cas",
  "isolamento-sessoes", "nenhum-envio-real",
]);

// A caller must explicitly promote scenarios only after obtaining all real evidence.
export function pendingScenarioResults() {
  return SCENARIO_NAMES.map(name => ({ name, status: "blocked" }));
}
