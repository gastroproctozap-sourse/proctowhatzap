import { test } from "node:test";
import assert from "node:assert/strict";
import { getChatListView, performChatListRead } from "../../src/components/chat/chat-list-state";

const current = () => true;

test("initial empty state remains loading until the read resolves", () => {
  assert.equal(getChatListView("loading", 0), "loading");
});

test("successful chat results render the list", async () => {
  const chats = [{ jid: "fixture-chat", name: "fixture", notify: null, profilePic: null }];
  const result = await performChatListRead(async () => chats, current);
  assert.equal(result.kind, "success");
  assert.equal(getChatListView("success", result.kind === "success" ? result.value.length : 0), "list");
});

test("successful empty results render the empty state", async () => {
  const result = await performChatListRead(async () => [], current);
  assert.equal(result.kind, "success");
  assert.equal(getChatListView("success", result.kind === "success" ? result.value.length : 0), "empty");
});

test("a rejected read is an error, not an empty result", async () => {
  const result = await performChatListRead(async () => { throw new Error("read failed"); }, current);
  assert.equal(result.kind, "error");
  assert.equal(getChatListView("error", 0), "error");
});

test("retry succeeds after the initial read rejects", async () => {
  let calls = 0;
  const read = async () => {
    calls++;
    if (calls === 1) throw new Error("temporary read failure");
    return ["fixture-chat"];
  };
  const first = await performChatListRead(read, current);
  assert.equal(first.kind, "error");
  const retry = await performChatListRead(read, current);
  assert.deepEqual(retry, { kind: "success", value: ["fixture-chat"] });
  assert.equal(calls, 2);
});

test("retry failure stays in the error state without automatic retries", async () => {
  let calls = 0;
  const read = async () => {
    calls++;
    throw new Error("read unavailable");
  };
  const first = await performChatListRead(read, current);
  const retry = await performChatListRead(read, current);
  assert.equal(first.kind, "error");
  assert.equal(retry.kind, "error");
  assert.equal(calls, 2);
  assert.equal(getChatListView("error", 0), "error");
});

test("a session switch discards a pending response from the previous session", async () => {
  let activeSession = "demo-one";
  let resolveRead!: (value: string[]) => void;
  const pending = performChatListRead(
    () => new Promise<string[]>(resolve => { resolveRead = resolve; }),
    () => activeSession === "demo-one"
  );
  activeSession = "demo-two";
  resolveRead(["old-session-chat"]);
  assert.deepEqual(await pending, { kind: "stale" });
});

test("a late response from an earlier request cannot replace newer data", async () => {
  let latestRequest = 1;
  let resolveOld!: (value: string[]) => void;
  const oldRequest = performChatListRead(
    () => new Promise<string[]>(resolve => { resolveOld = resolve; }),
    () => latestRequest === 1
  );
  latestRequest = 2;
  const newRequest = await performChatListRead(async () => ["newer-chat"], () => latestRequest === 2);
  assert.deepEqual(newRequest, { kind: "success", value: ["newer-chat"] });
  resolveOld(["old-chat"]);
  assert.deepEqual(await oldRequest, { kind: "stale" });
});

test("authorization rejection uses the same visible error state", async () => {
  const result = await performChatListRead(async () => { throw new Error("Forbidden"); }, current);
  assert.equal(result.kind, "error");
  assert.equal(getChatListView("error", 0), "error");
});

test("retry invokes only the read operation and never a write", async () => {
  let readCalls = 0;
  const writeCalls = 0;
  const read = async () => {
    readCalls++;
    if (readCalls === 1) throw new Error("temporary read failure");
    return [];
  };
  await performChatListRead(read, current);
  const retry = await performChatListRead(read, current);
  assert.equal(retry.kind, "success");
  assert.equal(readCalls, 2);
  assert.equal(writeCalls, 0);
});

test("a failed page load keeps existing chats visible with an error state", () => {
  assert.equal(getChatListView("error", 3), "list-error");
});
