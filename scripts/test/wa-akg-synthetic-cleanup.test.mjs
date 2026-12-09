import assert from "node:assert/strict";
import { test } from "node:test";
import domain from "../../src/modules/whatsapp/ai/attendance-domain.ts";
import { planSyntheticFixture } from "./wa-akg-synthetic-seed.mjs";
import { createOfflineCleanupSandbox, planSyntheticCleanup } from "./wa-akg-synthetic-cleanup.mjs";
import * as cleanupModule from "./wa-akg-synthetic-cleanup.mjs";

const key = new Uint8Array(32).fill(7);
const tables = ["events", "attendances", "messages", "accesses", "contacts", "sessions", "users"];

function fixture(plan) {
  const [session] = plan.sessions;
  const [conversation] = plan.conversations;
  const attendanceId = `attendance-${plan.runId}`;
  const attendance = {
    id: attendanceId, sessionId: session.id, remoteJid: conversation.jid,
    jidHash: domain.createAttendanceJidHash(conversation.jid),
    assignedUserId: plan.users[2].id,
  };
  const event = {
    id: `event-${plan.runId}`, attendanceId, sessionIdSnapshot: session.id,
    sessionOwnerIdSnapshot: plan.users[0].id, actorId: plan.users[2].id,
    assigneeId: plan.users[2].id, previousAssigneeId: null,
    conversationHashKeyVersion: 1,
    conversationHash: domain.createConversationHmac({
      sessionId: session.id, remoteJid: conversation.jid, key, keyVersion: 1,
    }),
  };
  const outgoingId = `waakg-${plan.runId}-out-12345678-1234-4123-8123-123456789abc`;
  const outgoing = {
    id: outgoingId, keyId: outgoingId, sessionId: session.id,
    remoteJid: conversation.jid, contactId: null, fromMe: true,
  };
  return {
    users: plan.users.map(({ key: ignored, ...row }) => { void ignored; return row; }),
    sessions: plan.sessions.map(({ key: ignored, ...row }) => { void ignored; return row; }),
    contacts: structuredClone(plan.contacts), accesses: structuredClone(plan.accesses),
    messages: [...structuredClone(plan.messages), outgoing],
    attendances: [attendance], events: [event], otherReferences: [],
    manifest: { runId: plan.runId, messages: [outgoingId], attendances: [attendanceId], events: [event.id] },
  };
}

async function twoRuns() {
  const first = (await planSyntheticFixture()).plan;
  const second = (await planSyntheticFixture()).plan;
  const a = fixture(first);
  const b = fixture(second);
  const graph = Object.fromEntries(tables.map(table => [table, [...a[table], ...b[table]]]));
  graph.otherReferences = [];
  return { first, second, a, b, graph, manifest: a.manifest };
}

test("offline cleanup deletes only inventoried PKs of its own run in dependency order", async () => {
  const { first, b, graph, manifest } = await twoRuns();
  const adapter = createOfflineCleanupSandbox(graph);
  const result = await adapter.cleanup(first, key, manifest);
  assert.equal(result.runId, first.runId);
  assert.deepEqual(result.deleted, {
    events: 1, attendances: 1, messages: 5, accesses: 3, contacts: 2, sessions: 2, users: 6,
  });
  for (const table of tables) assert.deepEqual(adapter.state[table], structuredClone(b[table]));
  assert.deepEqual([...new Set(adapter.calls.map(([table]) => table))], tables);
});

test("foreign incoming references and altered HMAC prevent any deletion", async () => {
  const { first, graph, manifest } = await twoRuns();
  graph.otherReferences.push({ table: "foreign-table", target: first.sessions[0].id });
  const adapter = createOfflineCleanupSandbox(graph);
  await assert.rejects(adapter.cleanup(first, key, manifest), { code: "FOREIGN_REFERENCE" });
  assert.deepEqual(adapter.calls, []);
  graph.otherReferences = [];
  graph.events[0].conversationHash[0] ^= 1;
  assert.throws(() => planSyntheticCleanup(first, graph, key, manifest), { code: "FOREIGN_REFERENCE" });
});

test("a foreign message referencing an owned contact blocks cleanup", async () => {
  const { first, graph, manifest } = await twoRuns();
  graph.messages[4 + 1].contactId = first.contacts[0].id;
  const adapter = createOfflineCleanupSandbox(graph);
  await assert.rejects(adapter.cleanup(first, key, manifest), { code: "FOREIGN_REFERENCE" });
  assert.deepEqual(adapter.calls, []);
});

test("a foreign session or access referencing an owned user blocks cleanup", async () => {
  for (const table of ["sessions", "accesses"]) {
    const { first, second, graph, manifest } = await twoRuns();
    const foreignId = table === "sessions" ? second.sessions[0].id : second.accesses[0].id;
    graph[table].find(row => row.id === foreignId).userId = first.users[0].id;
    const adapter = createOfflineCleanupSandbox(graph);
    await assert.rejects(adapter.cleanup(first, key, manifest), { code: "FOREIGN_REFERENCE" });
    assert.deepEqual(adapter.calls, []);
  }
});

test("revoked access can be absent, but missing fixture owners block deletion", async () => {
  const { first, graph, manifest } = await twoRuns();
  graph.accesses = graph.accesses.filter(row => row.id !== first.accesses[0].id);
  graph.accesses.find(row => row.id === first.accesses[1].id).canHandle = false;
  assert.equal(planSyntheticCleanup(first, graph, key, manifest).accesses.length, 2);
  graph.users = graph.users.filter(row => row.id !== first.users[0].id);
  const adapter = createOfflineCleanupSandbox(graph);
  await assert.rejects(adapter.cleanup(first, key, manifest), { code: "FIXTURE_MISSING" });
  assert.deepEqual(adapter.calls, []);
});

test("dynamic records require an exact run-scoped PK manifest", async () => {
  const { first, second, graph, manifest } = await twoRuns();
  for (const invalid of [
    { ...manifest, runId: second.runId },
    { ...manifest, messages: [] },
    { ...manifest, events: [...manifest.events, manifest.events[0]] },
  ]) {
    const adapter = createOfflineCleanupSandbox(graph);
    await assert.rejects(adapter.cleanup(first, key, invalid),
      { code: invalid.runId !== first.runId || invalid.events.length > 1 ? "INVALID_MANIFEST" : "MANIFEST_MISMATCH" });
    assert.deepEqual(adapter.calls, []);
  }
});

test("the cleanup executor cannot accept a database adapter", () => {
  assert.equal(cleanupModule.executeSyntheticCleanup, undefined);
  assert.equal(cleanupModule.executeSyntheticCleanupWithAdapter, undefined);
  assert.throws(() => createOfflineCleanupSandbox({ transaction() {} }));
});

test("count mismatch and failed postcheck roll back the entire offline transaction", async () => {
  const { first, graph, manifest } = await twoRuns();
  for (const option of [
    { failAt: first.contacts[0].id },
    { retainAt: first.users[5].id },
    { injectSession: { id: "foreign-session", userId: first.users[0].id } },
  ]) {
    const adapter = createOfflineCleanupSandbox(graph, option);
    await assert.rejects(adapter.cleanup(first, key, manifest),
      { code: option.failAt ? "DELETE_COUNT_MISMATCH" : "POSTCHECK_FAILED" });
    assert.deepEqual(adapter.state, structuredClone(graph));
  }
});
