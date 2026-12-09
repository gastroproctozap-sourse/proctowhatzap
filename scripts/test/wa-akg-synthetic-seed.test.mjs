import assert from "node:assert/strict";
import { test } from "node:test";
import bcrypt from "bcryptjs";
import {
  createSyntheticSeedApi,
  planSyntheticFixture,
  validateSyntheticPlan,
} from "./wa-akg-synthetic-seed.mjs";

const env = () => ({
  WA_AKG_LAB_RUNNER: "true",
  WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "true",
  WA_AKG_LAB_CONFIRM_TARGET: "wa_akg_homolog",
  WA_AKG_LAB_DATABASE_URL: "mysql://wa_akg_lab:offline@127.0.0.1:3306/wa_akg_homolog",
});

function mockClient() {
  const state = {
    calls: [],
    users: [],
    sessions: [],
    accesses: [],
    contacts: [],
    messages: [],
    identity: { databaseName: "wa_akg_homolog", currentUser: "wa_akg_lab@127.0.0.1", serverPort: 3306 },
    counts: {},
  };
  const create = (model, collection) => async ({ data }) => {
    state.calls.push(`create:${model}`);
    collection.push(structuredClone(data));
  };
  const find = (model, collection, fields) => async (query) => {
    state.calls.push({ model, query });
    return collection.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])));
  };
  const tx = {
    $queryRaw: async () => {
      state.calls.push("identity");
      return [state.identity];
    },
    user: {
      create: create("user", state.users),
      findMany: find("user", state.users, ["id", "email", "role"]),
    },
    session: {
      create: create("session", state.sessions),
      findMany: find("session", state.sessions, ["id", "userId", "sessionId"]),
    },
    sessionAccess: {
      create: create("access", state.accesses),
      findMany: find("sessionAccess", state.accesses, ["id", "sessionId", "userId", "canHandle"]),
    },
    contact: {
      create: create("contact", state.contacts),
      findMany: find("contact", state.contacts, ["id", "sessionId", "jid", "name"]),
    },
    message: {
      create: create("message", state.messages),
      findMany: find("message", state.messages, [
        "id", "sessionId", "contactId", "remoteJid", "keyId",
        "fromMe", "type", "content", "status", "timestamp",
      ]),
    },
  };
  for (const model of [
    "session", "webhook", "notification", "conversationAttendance", "contact",
    "message", "group", "autoReply", "story", "scheduledMessage", "botConfig",
    "label", "authState", "broadcastLog", "conversationEvent",
  ]) {
    tx[model] ??= {};
    tx[model].count = async (query) => {
      state.calls.push({ model: `count:${model}`, query });
      return state.counts[model] ?? 0;
    };
  }
  class Client {
    constructor(options) {
      state.options = options;
    }
    async $transaction(callback, options) {
      state.calls.push(`transaction:${options.isolationLevel}`);
      return callback(tx);
    }
    async $disconnect() {
      state.calls.push("disconnect");
    }
  }
  return { Client, state };
}

test("plans unique identities, bcrypt credentials and intended access topology", async () => {
  const first = await planSyntheticFixture();
  const second = await planSyntheticFixture();
  validateSyntheticPlan(first.plan);
  assert.notEqual(first.plan.runId, second.plan.runId);
  assert.notEqual(first.plan.users[0].id, second.plan.users[0].id);
  assert.equal(first.plan.users.length, 6);
  assert.equal(first.plan.sessions.length, 2);
  assert.match(first.plan.conversations[0].jid, /^999[0-9]{13}@s\.whatsapp\.net$/);
  assert.equal(first.plan.conversations[0].jid, first.plan.conversations[1].jid);
  assert.equal(first.plan.sessions.every((s) => s.userId === first.plan.users[0].id), true);
  assert.deepEqual(first.plan.accesses.map((a) => a.canHandle), [true, true, false]);
  assert.equal(await bcrypt.compare(first.password, first.plan.users[0].password), true);
  assert.equal(first.plan.users.every((u) => u.password === first.plan.users[0].password), true);
  assert.equal(first.plan.accesses.some((a) => a.userId === first.plan.users[5].id), false);
  assert.equal(first.plan.accesses.every((a) => a.sessionId === first.plan.sessions[0].id), true);
  assert.equal(first.plan.conversations.length, 2);
  assert.equal(first.plan.contacts.length, 2);
  assert.equal(first.plan.messages.length, 4);
  for (const conversation of first.plan.conversations) {
    const session = first.plan.sessions.find((s) => s.id === conversation.sessionId);
    const contact = first.plan.contacts.find((c) => c.id === conversation.contactId);
    const messages = first.plan.messages.filter((m) => m.contactId === contact.id);
    assert.equal(conversation.sessionExternalId, session.sessionId);
    assert.equal(contact.jid, conversation.jid);
    assert.equal(contact.sessionId, session.id);
    assert.equal(messages.length, 2);
    assert.equal(messages.every((m) => m.sessionId === session.id && m.remoteJid === conversation.jid), true);
    assert.equal(messages.some((m) => m.keyId === conversation.requestKeyId && !m.fromMe), true);
  }
});

test("rejects altered plans and unsafe environment before transaction", async () => {
  const { plan } = await planSyntheticFixture();
  const { Client, state } = mockClient();
  const api = createSyntheticSeedApi(Client, env());
  const altered = structuredClone(plan);
  altered.accesses[0].userId = "other-run-user";
  await assert.rejects(api.seed(altered), { code: "INVALID_PLAN" });
  const alteredMessage = structuredClone(plan);
  alteredMessage.messages[0].sessionId = alteredMessage.sessions[1].id;
  await assert.rejects(api.seed(alteredMessage), { code: "INVALID_PLAN" });
  assert.deepEqual(state.calls, []);
  assert.throws(() => createSyntheticSeedApi(Client, { ...env(), DATABASE_URL: "" }));
  assert.throws(() => createSyntheticSeedApi(Client, { ...env(), WA_AKG_LAB_RUNNER: "false" }));
});

test("seed performs identity preflight in the serializable write transaction", async () => {
  const { plan } = await planSyntheticFixture();
  const { Client, state } = mockClient();
  const environment = env();
  const api = createSyntheticSeedApi(Client, environment);
  assert.equal(state.options.datasources.db.url, environment.WA_AKG_LAB_DATABASE_URL);
  assert.deepEqual(await api.seed(plan), { runId: plan.runId });
  assert.deepEqual(state.calls.slice(0, 3), ["transaction:Serializable", "identity", "create:user"]);
  assert.equal(state.users.length, 6);
  assert.equal(state.sessions.length, 2);
  assert.equal(state.accesses.length, 3);
  assert.equal(state.contacts.length, 2);
  assert.equal(state.messages.length, 4);
  assert.deepEqual(state.contacts, plan.contacts);
  assert.deepEqual(state.messages, plan.messages);
  await api.disconnect();
});

test("identity mismatch and environment changes prevent all writes", async () => {
  const { plan } = await planSyntheticFixture();
  const { Client, state } = mockClient();
  const environment = env();
  const api = createSyntheticSeedApi(Client, environment);
  state.identity.databaseName = "other";
  await assert.rejects(api.seed(plan), { code: "CONNECTED_DATABASE_IDENTITY_MISMATCH" });
  assert.equal(state.calls.some((call) => typeof call === "string" && call.startsWith("create:")), false);
  environment.DATABASE_URL = "present";
  await assert.rejects(api.seed(plan));
  assert.equal(state.calls.filter((call) => call === "identity").length, 1);
});

test("cleanup validates PKs and relations but preserves all fixtures", async () => {
  const { plan } = await planSyntheticFixture();
  const { Client, state } = mockClient();
  const api = createSyntheticSeedApi(Client, env());
  await api.seed(plan);
  const before = structuredClone([state.users, state.sessions, state.accesses, state.contacts, state.messages]);
  assert.deepEqual(await api.cleanup(plan), {
    runId: plan.runId, deleted: false, reason: "SAFETY_NOT_PROVEN",
  });
  assert.deepEqual([state.users, state.sessions, state.accesses, state.contacts, state.messages], before);
  assert.equal(state.calls.filter((call) => call === "identity").length, 2);
  const userRead = state.calls.find((call) => call.model === "user");
  const sessionRead = state.calls.find((call) => call.model === "session");
  const accessRead = state.calls.find((call) => call.model === "sessionAccess");
  assert.deepEqual(userRead.query.where.id.in, plan.users.map(({ id }) => id));
  assert.deepEqual(sessionRead.query.where.id.in, plan.sessions.map(({ id }) => id));
  assert.deepEqual(accessRead.query.where.OR, [
    { sessionId: { in: plan.sessions.map(({ id }) => id) } },
    { userId: { in: plan.users.map(({ id }) => id) } },
  ]);
  const contactCount = state.calls.find((call) => call.model === "count:contact");
  const messageCount = state.calls.find((call) => call.model === "count:message");
  assert.deepEqual(contactCount.query.where.id.notIn, plan.contacts.map(({ id }) => id));
  assert.deepEqual(messageCount.query.where.OR, [
    { sessionId: { in: plan.sessions.map(({ id }) => id) }, id: { notIn: plan.messages.map(({ id }) => id) } },
    { contactId: { in: plan.contacts.map(({ id }) => id) }, id: { notIn: plan.messages.map(({ id }) => id) } },
  ]);

  state.accesses[0].userId = "other-run-user";
  await assert.rejects(api.cleanup(plan), { code: "FIXTURE_MISMATCH" });
  state.accesses[0].userId = plan.accesses[0].userId;
  state.messages[0].remoteJid = "foreign@s.whatsapp.net";
  await assert.rejects(api.cleanup(plan), { code: "FIXTURE_MISMATCH" });
  state.messages[0].remoteJid = plan.messages[0].remoteJid;
  state.counts.message = 1;
  await assert.rejects(api.cleanup(plan), { code: "UNEXPECTED_RELATIONS" });
  assert.deepEqual([state.users, state.sessions, state.accesses, state.contacts, state.messages], before);
});

test("transaction errors are sanitized", async () => {
  const { plan } = await planSyntheticFixture();
  class Client {
    async $transaction() { throw new Error("sensitive driver detail"); }
  }
  const api = createSyntheticSeedApi(Client, env());
  await assert.rejects(api.seed(plan), {
    code: "TRANSACTION_FAILED",
    message: "SYNTHETIC_SEED_BLOCKED:TRANSACTION_FAILED",
  });
});
