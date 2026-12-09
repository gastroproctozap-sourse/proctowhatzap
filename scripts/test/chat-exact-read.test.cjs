/* eslint-disable @typescript-eslint/no-require-imports -- Dependencies are intercepted before loading the service. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const queries = [];
const rawQueries = [];
let contactReads = 0;
const prisma = {
  $queryRawUnsafe: async (sql, ...args) => {
    rawQueries.push({ sql, args });
    if (sql.includes("SELECT m1.remoteJid")) {
      return [{ remoteJid: "allowed", content: "test", timestamp: new Date(0), type: "text" }];
    }
    return [{ id: "exact-id" }];
  },
  contact: {
    findFirst: async () => { contactReads++; return { jid: "alternate", lid: "lid", remoteJidAlt: null }; },
    findMany: async () => [],
  },
  group: { findMany: async () => [] },
  message: { findMany: async query => {
    queries.push(query);
    return queries.length % 2 === 1 ? [{ remoteJid: "allowed", quoteId: "quote", timestamp: new Date(0) }] : [
      { keyId: "quote", remoteJid: "ALLOWED", content: "other conversation" },
    ];
  } },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/prisma") return { prisma };
  if (request === "@/lib/jid-utils") return { normalizeJid: () => "normalized" };
  if (request === "@/modules/whatsapp/manager") return { waManager: {} };
  if (request === "@/lib/webhook") return { onMessageSent() {} };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatService } = require("../../src/modules/whatsapp/chat.service.ts");

test("exact read limits messages and quotes to the authorized JID without resolving aliases", async () => {
  const result = await ChatService.getMessages("session", "allowed", 50, undefined, true);
  assert.equal(contactReads, 0);
  assert.match(rawQueries[0].sql, /BINARY remoteJid = BINARY \?/);
  assert.deepEqual(rawQueries[0].args, ["session", "allowed", 51]);
  assert.deepEqual(queries[0].where.id, { in: ["exact-id"] });
  assert.deepEqual(queries[0].where.remoteJid, { in: ["allowed"] });
  assert.equal(queries[1].where.remoteJid, "allowed");
  assert.equal(result.messages[0].quoted, null);
});

test("normal read retains alias resolution and existing quote behavior", async () => {
  queries.length = 0;
  await ChatService.getMessages("session", "allowed");
  assert.equal(contactReads, 1);
  assert.deepEqual(queries[0].where.remoteJid.in, ["allowed", "normalized", "alternate", "lid"]);
  assert.equal("remoteJid" in queries[1].where, false);
});

test("controlled chat list filters exact JIDs before grouping and binds parameters in order", async () => {
  rawQueries.length = 0;
  await ChatService.getChatsList("session", 20, "2024-01-01T00:00:00.000Z", undefined, ["allowed"], true);
  assert.match(rawQueries[0].sql, /AND BINARY remoteJid IN \(\?\)/);
  assert.match(rawQueries[0].sql, /AND BINARY m1\.remoteJid IN \(\?\)/);
  assert.deepEqual(rawQueries[0].args, ["session", "allowed", "session", "allowed", new Date("2024-01-01T00:00:00.000Z"), 20]);

  await ChatService.getChatsList("session", 20, undefined, undefined, ["allowed"]);
  assert.doesNotMatch(rawQueries[1].sql, /BINARY/);
  assert.deepEqual(rawQueries[1].args, ["session", "session", "allowed", 20]);
});
