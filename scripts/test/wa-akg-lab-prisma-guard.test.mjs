import assert from "node:assert/strict";
import { test } from "node:test";
import { createVerifiedLabPrisma } from "./wa-akg-lab-prisma-guard.mjs";

function environment() {
  return {
    WA_AKG_TEST_MODE: "true",
    WA_AKG_LAB_RUNNER: "true",
    WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "true",
    WA_AKG_LAB_CONFIRM_TARGET: "wa_akg_homolog",
    WA_AKG_LAB_DATABASE_URL: "mysql://wa_akg_lab:synthetic@127.0.0.1:3306/wa_akg_homolog",
  };
}

function fixture() {
  const calls = [];
  let identity = { databaseName: "wa_akg_homolog", currentUser: "wa_akg_lab@127.0.0.1", serverPort: 3306 };
  class Client {
    user = { findUnique() {}, update() {} };
    constructor(options) { calls.push(["construct", options]); }
    async $transaction(callback) {
      calls.push("begin");
      const tx = {
        async $queryRaw() { calls.push("identity"); return [identity]; },
        async $queryRawUnsafe(query, ...args) { calls.push(["raw", query, args]); return []; },
        user: {
          async findUnique(input) { calls.push(["read", input]); return { id: "synthetic" }; },
          async update(input) { calls.push(["write", input]); return { id: "synthetic" }; },
        },
      };
      return callback(tx);
    }
    async $disconnect() { calls.push("disconnect"); }
  }
  return { Client, calls, setIdentity(value) { identity = value; } };
}

test("each model, raw and interactive transaction verifies its own connection first", async () => {
  const { Client, calls } = fixture();
  const prisma = createVerifiedLabPrisma(Client, environment());
  assert.deepEqual(await prisma.user.findUnique({ where: { id: "synthetic" } }), { id: "synthetic" });
  await prisma.$queryRawUnsafe("SELECT ?", 1);
  await prisma.$transaction(tx => tx.user.update({ where: { id: "synthetic" }, data: {} }));
  assert.deepEqual(calls.slice(1).map(call => Array.isArray(call) ? call[0] : call), [
    "begin", "identity", "read", "begin", "identity", "raw", "begin", "identity", "write",
  ]);
  await prisma.$disconnect();
});

test("identity mismatch, changed configuration and unsupported operations fail closed", async () => {
  const env = environment();
  const { Client, calls, setIdentity } = fixture();
  const prisma = createVerifiedLabPrisma(Client, env);
  setIdentity({ databaseName: "wrong", currentUser: "wa_akg_lab@127.0.0.1", serverPort: 3306 });
  await assert.rejects(prisma.user.update({ data: {} }), { code: "CONNECTED_DATABASE_IDENTITY_MISMATCH" });
  assert.equal(calls.some(call => Array.isArray(call) && call[0] === "write"), false);
  assert.throws(() => prisma.$transaction([]), { code: "INTERACTIVE_TRANSACTION_REQUIRED" });
  assert.throws(() => prisma.$extends, { code: "UNSUPPORTED_CLIENT_OPERATION" });
  env.WA_AKG_LAB_DATABASE_URL = env.WA_AKG_LAB_DATABASE_URL.replace("synthetic", "changed");
  assert.throws(() => prisma.user.update({ data: {} }), { code: "CONFIG_CHANGED" });
  assert.throws(() => createVerifiedLabPrisma(Client, { ...environment(), DATABASE_URL: "" }));
  assert.throws(() => createVerifiedLabPrisma(Client, { ...environment(), WA_AKG_BROWSER_TEST_MODE: "true" }), {
    code: "SAFE_SERVER_MODE_REQUIRED",
  });
});
