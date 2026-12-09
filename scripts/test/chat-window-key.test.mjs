import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("ChatWindow remounts per session and jid to isolate input, reply, send and late fetch state", () => {
  const source = readFileSync("src/components/chat/chat-layout-client.tsx", "utf8");
  const tag = source.match(/<ChatWindow[\s\S]*?\/>/)?.[0] ?? "";
  assert.match(tag, /key=\{`\$\{sessionId\}:\$\{selectedChat\.jid\}`\}/);
});