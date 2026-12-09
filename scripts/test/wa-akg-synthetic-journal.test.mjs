import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import referralModule from "../../src/modules/whatsapp/ai/human-referral-queue.ts";
import journalModule from "../../src/modules/whatsapp/ai/journal.ts";
import { planSyntheticFixture } from "./wa-akg-synthetic-seed.mjs";
import {
  initializeSyntheticJournal,
  initializeWorkspaceSyntheticJournal,
  planSyntheticJournal,
} from "./wa-akg-synthetic-journal.mjs";

const { hasHumanReferral } = referralModule;
test("journal plan matches real referral lookup keys and receipt semantics with mock", async () => {
  const { plan } = await planSyntheticFixture();
  const entries = planSyntheticJournal(plan);
  assert.equal(entries.length, 2);
  const receipts = new Map(entries.map((entry) => [entry.receiptKey, entry.receipt]));
  const journal = {
    async listHumanReferrals(sessionId) {
      return entries.filter((entry) => entry.sessionId === sessionId)
        .map(({ jid, messageId }) => ({ jid, messageId, createdAt: "2020-01-01T00:00:00.000Z" }));
    },
    async read(key) { return receipts.get(key) ?? null; },
  };
  for (const [index, entry] of entries.entries()) {
    const conversation = plan.conversations[index];
    assert.equal(entry.sessionId, conversation.sessionExternalId);
    assert.equal(entry.messageId, conversation.requestKeyId);
    assert.equal(entry.chatKey, JSON.stringify([conversation.sessionExternalId, conversation.jid]));
    assert.equal(entry.receiptKey, JSON.stringify([conversation.sessionExternalId, conversation.jid, conversation.requestKeyId]));
    assert.deepEqual(entry.chat, { human: true, botIds: [] });
    assert.deepEqual(entry.receipt, { status: "human", decision: "human_request" });
    assert.equal(await hasHumanReferral(journal, entry.sessionId, entry.jid), true);
    assert.equal(await hasHumanReferral(journal, conversation.sessionId, entry.jid), false);
  }
  receipts.get(entries[0].receiptKey).decision = "outgoing_pause";
  assert.equal(await hasHumanReferral(journal, entries[0].sessionId, entries[0].jid), false);
});

test("workspace journal uses the application's path and cannot overwrite existing data", async (t) => {
  const { plan } = await planSyntheticFixture();
  const secret = "synthetic-only-secret-32-characters-minimum";
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wa-akg-attendance-workspace-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "data"));
  const result = await initializeWorkspaceSyntheticJournal({
    plan, workspaceDirectory: root, secret,
  });
  assert.equal(result.journalDirectory, path.join(await fs.realpath(root), "data", "whatsapp-ai"));
  const journal = new journalModule.ResponseJournal(result.journalDirectory, secret);
  for (const entry of planSyntheticJournal(plan)) {
    assert.equal(await hasHumanReferral(journal, entry.sessionId, entry.jid), true);
  }
  await assert.rejects(initializeWorkspaceSyntheticJournal({
    plan, workspaceDirectory: root, secret,
  }), { code: "TEMP_DIRECTORY_NOT_EMPTY" });
});

test("journal rejects altered plans and unsafe or missing explicit directories without writing", async () => {
  const { plan } = await planSyntheticFixture();
  const secret = "synthetic-only-secret-32-characters-minimum";
  const broken = structuredClone(plan);
  broken.conversations[0].requestKeyId = "other-message";
  assert.throws(() => planSyntheticJournal(broken), { code: "INVALID_PLAN" });
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: ".", secret }), { code: "INVALID_ARGUMENTS" });
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: os.tmpdir(), secret }), { code: "INVALID_ARGUMENTS" });
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: path.join(os.tmpdir(), `waakg-seed-${randomUUID()}`), secret: "short" }), { code: "INVALID_ARGUMENTS" });
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: path.join(os.tmpdir(), `waakg-seed-${randomUUID()}`), secret }), { code: "INITIALIZATION_FAILED" });
});

test("initialization uses real journal format over mocked filesystem and refuses reuse", async (t) => {
  const { plan } = await planSyntheticFixture();
  const secret = "synthetic-only-secret-32-characters-minimum";
  const root = path.join(os.tmpdir(), `waakg-seed-${randomUUID()}`);
  const directories = new Set([root]);
  const files = new Map();
  const writes = [];
  let rootIsSymlink = false;
  const missing = () => Object.assign(new Error("not found"), { code: "ENOENT" });
  t.mock.method(fs, "lstat", async (name) => {
    if (!directories.has(name)) throw missing();
    return { isDirectory: () => true, isSymbolicLink: () => rootIsSymlink };
  });
  t.mock.method(fs, "realpath", async (name) => path.resolve(name));
  t.mock.method(fs, "readdir", async (name) => [...directories, ...files.keys()]
    .filter((child) => child !== name && path.dirname(child) === name));
  t.mock.method(fs, "mkdir", async (name, options) => {
    if (directories.has(name) && !options?.recursive) {
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    }
    directories.add(name);
    writes.push(name);
  });
  t.mock.method(fs, "open", async (name) => ({
    async writeFile(content) { files.set(name, content); writes.push(name); },
    async sync() {},
    async close() {},
  }));
  t.mock.method(fs, "rename", async (from, to) => {
    if (!files.has(from)) throw missing();
    assert.equal(files.has(to), false);
    files.set(to, files.get(from));
    files.delete(from);
  });
  t.mock.method(fs, "writeFile", async (name, data) => { files.set(name, data); writes.push(name); });
  t.mock.method(fs, "readFile", async (name) => {
    if (!files.has(name)) throw missing();
    return files.get(name);
  });
  t.mock.method(fs, "unlink", async (name) => { files.delete(name); });
  t.mock.method(fs, "rmdir", async (name) => { directories.delete(name); });

  rootIsSymlink = true;
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: root, secret }), { code: "UNSAFE_TEMP_DIRECTORY" });
  rootIsSymlink = false;
  const outside = path.resolve(`waakg-seed-${randomUUID()}`);
  directories.add(outside);
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: outside, secret }), { code: "UNSAFE_TEMP_DIRECTORY" });
  assert.equal(writes.length, 0);

  const result = await initializeSyntheticJournal({ plan, temporaryDirectory: root, secret });
  assert.equal(result.journalDirectory, path.join(root, `journal-${plan.runId}`));
  assert.equal(writes.every((name) => name.startsWith(`${root}${path.sep}`)), true);
  const journal = new journalModule.ResponseJournal(result.journalDirectory, secret);
  for (const entry of planSyntheticJournal(plan)) {
    assert.deepEqual(await journal.read(entry.chatKey), entry.chat);
    assert.deepEqual(await journal.read(entry.receiptKey), entry.receipt);
    assert.equal(await hasHumanReferral(journal, entry.sessionId, entry.jid), true);
  }
  const writeCount = writes.length;
  await assert.rejects(initializeSyntheticJournal({ plan, temporaryDirectory: root, secret }), { code: "TEMP_DIRECTORY_NOT_EMPTY" });
  assert.equal(writes.length, writeCount);
});
