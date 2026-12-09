import { timingSafeEqual } from "node:crypto";
import attendanceDomain from "../../src/modules/whatsapp/ai/attendance-domain.ts";
import { validateSyntheticPlan } from "./wa-akg-synthetic-seed.mjs";

const TABLES = ["events", "attendances", "messages", "accesses", "contacts", "sessions", "users"];
const { createAttendanceJidHash, createConversationHmac } = attendanceDomain;

function blocked(code) {
  throw Object.assign(new Error(`SYNTHETIC_CLEANUP_BLOCKED:${code}`), { code });
}

function uniqueRows(rows) {
  if (!Array.isArray(rows)) blocked("INCOMPLETE_INVENTORY");
  const ids = new Set();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id)) blocked("INVALID_INVENTORY");
    ids.add(row.id);
  }
}

function sameBytes(actual, expected) {
  return actual instanceof Uint8Array && actual.length === expected.length &&
    timingSafeEqual(Buffer.from(actual), expected);
}

// The adapter must supply a complete graph of related rows, including incoming
// references and schema/trigger checks. The production database adapter is not
// implemented; this function alone is not proof of database isolation.
export function planSyntheticCleanup(plan, graph, historyKey, manifest) {
  validateSyntheticPlan(plan);
  if (!(historyKey instanceof Uint8Array) || historyKey.length < 32) blocked("HISTORY_KEY_REQUIRED");
  if (!manifest || manifest.runId !== plan.runId) blocked("INVALID_MANIFEST");
  for (const table of ["messages", "attendances", "events"]) {
    if (!Array.isArray(manifest[table]) ||
        manifest[table].some(id => typeof id !== "string" || !id) ||
        new Set(manifest[table]).size !== manifest[table].length) blocked("INVALID_MANIFEST");
  }
  if (!graph || !Array.isArray(graph.otherReferences)) blocked("INCOMPLETE_INVENTORY");
  for (const table of TABLES) uniqueRows(graph[table]);

  const userIds = new Set(plan.users.map(row => row.id));
  const sessionIds = new Set(plan.sessions.map(row => row.id));
  const contactIds = new Set(plan.contacts.map(row => row.id));
  const expectedUsers = new Map(plan.users.map(row => [row.id, row]));
  const expectedSessions = new Map(plan.sessions.map(row => [row.id, row]));
  const expectedContacts = new Map(plan.contacts.map(row => [row.id, row]));
  const expectedAccesses = new Map(plan.accesses.map(row => [row.id, row]));
  const expectedMessages = new Map(plan.messages.map(row => [row.id, row]));
  const conversationBySession = new Map(plan.conversations.map(row => [row.sessionId, row]));
  const pick = (table, predicate) => graph[table].filter(predicate);
  const inventory = Object.fromEntries(TABLES.map(table => [table, []]));

  for (const row of pick("users", row => userIds.has(row.id))) {
    const expected = expectedUsers.get(row.id);
    if (row.email !== expected.email || row.role !== expected.role) blocked("OWNERSHIP_MISMATCH");
    inventory.users.push(row.id);
  }
  for (const row of pick("sessions", row => sessionIds.has(row.id) || userIds.has(row.userId))) {
    const expected = expectedSessions.get(row.id);
    if (!expected || row.userId !== expected.userId || row.sessionId !== expected.sessionId) blocked("FOREIGN_REFERENCE");
    inventory.sessions.push(row.id);
  }
  for (const row of pick("contacts", row => contactIds.has(row.id) || sessionIds.has(row.sessionId))) {
    const expected = expectedContacts.get(row.id);
    if (!expected || row.sessionId !== expected.sessionId || row.jid !== expected.jid) blocked("FOREIGN_REFERENCE");
    inventory.contacts.push(row.id);
  }
  for (const row of pick("accesses", row => sessionIds.has(row.sessionId) || userIds.has(row.userId))) {
    const expected = expectedAccesses.get(row.id);
    if (!expected || row.sessionId !== expected.sessionId || row.userId !== expected.userId ||
        typeof row.canHandle !== "boolean") blocked("FOREIGN_REFERENCE");
    inventory.accesses.push(row.id);
  }
  const outgoingPrefix = `waakg-${plan.runId}-out-`;
  for (const row of pick("messages", row =>
    expectedMessages.has(row.id) || sessionIds.has(row.sessionId) || contactIds.has(row.contactId))) {
    const conversation = conversationBySession.get(row.sessionId);
    const expected = expectedMessages.get(row.id);
    if (!conversation || row.remoteJid !== conversation.jid ||
        (row.contactId != null && row.contactId !== conversation.contactId)) blocked("FOREIGN_REFERENCE");
    if (expected) {
      if (row.keyId !== expected.keyId || row.fromMe !== expected.fromMe ||
          row.contactId !== expected.contactId) blocked("OWNERSHIP_MISMATCH");
    } else if (row.id !== row.keyId || !row.id.startsWith(outgoingPrefix) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.id.slice(outgoingPrefix.length)) ||
        row.fromMe !== true) blocked("FOREIGN_REFERENCE");
    inventory.messages.push(row.id);
  }
  for (const row of pick("attendances", row => sessionIds.has(row.sessionId) || userIds.has(row.assignedUserId))) {
    const conversation = conversationBySession.get(row.sessionId);
    if (!conversation || row.remoteJid !== conversation.jid ||
        (row.assignedUserId != null && !userIds.has(row.assignedUserId))) blocked("FOREIGN_REFERENCE");
    const expectedJidHash = createAttendanceJidHash(row.remoteJid);
    if (!sameBytes(row.jidHash, expectedJidHash)) blocked("OWNERSHIP_MISMATCH");
    inventory.attendances.push(row.id);
  }
  const attendanceById = new Map(graph.attendances.filter(row => inventory.attendances.includes(row.id)).map(row => [row.id, row]));
  for (const row of pick("events", row =>
    attendanceById.has(row.attendanceId) || sessionIds.has(row.sessionIdSnapshot) ||
    userIds.has(row.sessionOwnerIdSnapshot) || userIds.has(row.actorId) ||
    userIds.has(row.assigneeId) || userIds.has(row.previousAssigneeId))) {
    const attendance = attendanceById.get(row.attendanceId);
    if (!attendance || row.sessionIdSnapshot !== attendance.sessionId ||
        row.sessionOwnerIdSnapshot !== plan.users[0].id ||
        [row.actorId, row.assigneeId, row.previousAssigneeId].some(id => id != null && !userIds.has(id)) ||
        row.conversationHashKeyVersion !== 1 ||
        !sameBytes(row.conversationHash, createConversationHmac({
          sessionId: attendance.sessionId, remoteJid: attendance.remoteJid, key: historyKey, keyVersion: 1,
        }))) {
      blocked("FOREIGN_REFERENCE");
    }
    inventory.events.push(row.id);
  }

  if (graph.otherReferences.length !== 0) blocked("FOREIGN_REFERENCE");
  for (const [table, expected] of [
    ["users", plan.users], ["sessions", plan.sessions], ["contacts", plan.contacts], ["messages", plan.messages],
  ]) {
    if (expected.some(row => !inventory[table].includes(row.id))) blocked("FIXTURE_MISSING");
  }
  for (const table of ["messages", "attendances", "events"]) {
    const actual = table === "messages"
      ? inventory.messages.filter(id => !expectedMessages.has(id))
      : inventory[table];
    if (actual.length !== manifest[table].length ||
        actual.some(id => !manifest[table].includes(id))) blocked("MANIFEST_MISMATCH");
  }
  return Object.freeze(Object.fromEntries(TABLES.map(table => [table, Object.freeze(inventory[table])])));
}

async function executeSyntheticCleanup(adapter, plan, historyKey, manifest) {
  let snapshot, manifestSnapshot;
  try {
    snapshot = structuredClone(plan);
    manifestSnapshot = structuredClone(manifest);
  } catch { blocked("INVALID_PLAN"); }
  validateSyntheticPlan(snapshot);
  if (!(historyKey instanceof Uint8Array) || historyKey.length < 32) blocked("HISTORY_KEY_REQUIRED");
  const key = new Uint8Array(historyKey);
  return adapter.transaction(async tx => {
    const graph = await tx.readGraph(structuredClone(snapshot));
    const inventory = planSyntheticCleanup(snapshot, graph, key, manifestSnapshot);
    for (const table of TABLES) {
      for (const id of inventory[table]) {
        if (await tx.deleteByPk(table, id) !== 1) blocked("DELETE_COUNT_MISMATCH");
      }
    }
    const after = await tx.readGraph(structuredClone(snapshot));
    for (const table of TABLES) {
      uniqueRows(after[table]);
      if (after[table].some(row => inventory[table].includes(row.id))) blocked("POSTCHECK_FAILED");
    }
    if (!Array.isArray(after.otherReferences) || after.otherReferences.length !== 0) blocked("POSTCHECK_FAILED");
    const users = new Set(snapshot.users.map(row => row.id));
    const sessions = new Set(snapshot.sessions.map(row => row.id));
    const contacts = new Set(snapshot.contacts.map(row => row.id));
    const attendances = new Set(inventory.attendances);
    if (after.sessions.some(row => users.has(row.userId)) ||
        after.contacts.some(row => sessions.has(row.sessionId)) ||
        after.accesses.some(row => sessions.has(row.sessionId) || users.has(row.userId)) ||
        after.messages.some(row => sessions.has(row.sessionId) || contacts.has(row.contactId)) ||
        after.attendances.some(row => sessions.has(row.sessionId) || users.has(row.assignedUserId)) ||
        after.events.some(row => attendances.has(row.attendanceId) || sessions.has(row.sessionIdSnapshot) ||
          [row.sessionOwnerIdSnapshot, row.actorId, row.assigneeId, row.previousAssigneeId].some(id => users.has(id)))) {
      blocked("POSTCHECK_FAILED");
    }
    return { runId: snapshot.runId, deleted: Object.fromEntries(TABLES.map(table => [table, inventory[table].length])) };
  });
}

// This sandbox owns only cloned in-memory arrays. It cannot accept a Prisma
// client or an external deletion callback; a database adapter is not provided.
export function createOfflineCleanupSandbox(initialGraph, faults = {}) {
  let state = structuredClone(initialGraph);
  const calls = [];
  const adapter = {
    async transaction(work) {
      const draft = structuredClone(state);
      let reads = 0;
      const tx = {
        async readGraph() {
          reads++;
          const result = structuredClone(draft);
          if (reads > 1 && faults.injectSession) result.sessions.push(structuredClone(faults.injectSession));
          return result;
        },
        async deleteByPk(table, id) {
          calls.push([table, id]);
          if (faults.failAt === id) return 0;
          const index = draft[table].findIndex(row => row.id === id);
          if (index < 0) return 0;
          const referenced =
            (table === "attendances" && draft.events.some(row => row.attendanceId === id)) ||
            (table === "contacts" && draft.messages.some(row => row.contactId === id)) ||
            (table === "sessions" && ["contacts", "messages", "accesses", "attendances"]
              .some(name => draft[name].some(row => row.sessionId === id))) ||
            (table === "users" && (draft.sessions.some(row => row.userId === id) ||
              draft.accesses.some(row => row.userId === id) ||
              draft.attendances.some(row => row.assignedUserId === id)));
          if (referenced) throw new Error("SIMULATED_FK_VIOLATION");
          if (faults.retainAt !== id) draft[table].splice(index, 1);
          return 1;
        },
      };
      const result = await work(tx);
      state = draft;
      return result;
    },
  };
  return {
    get state() { return structuredClone(state); },
    get calls() { return structuredClone(calls); },
    cleanup(plan, historyKey, manifest) {
      return executeSyntheticCleanup(adapter, plan, historyKey, manifest);
    },
  };
}
