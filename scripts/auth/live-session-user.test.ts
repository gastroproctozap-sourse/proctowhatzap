import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveLiveSessionUser } from "../../src/lib/live-session-user";

test("deleted session users are rejected by the live-user check", async () => {
  const lookup = async (id: string) => {
    assert.equal(id, "deleted-user");
    return null;
  };
  assert.equal(await resolveLiveSessionUser("deleted-user", lookup), null);
});

test("live-user lookup fails closed on store errors and mismatched identities", async () => {
  assert.equal(await resolveLiveSessionUser("user-a", async () => {
    throw new Error("offline test failure");
  }), null);
  assert.equal(await resolveLiveSessionUser("user-a", async () => ({ id: "user-b" })), null);
});

test("conversation and LLM routes check the current user record after session auth", async () => {
  const [conversations, llm] = await Promise.all([
    readFile(new URL("../../src/app/api/conversations/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../../src/app/api/llm/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(conversations, /getLiveSessionUser\(session\.user\.id\)/);
  assert.match(llm, /getLiveSessionUser\(session\.user\.id\)/g);
});
