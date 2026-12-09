import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openVerifiedLabClient } from "./dashboard-attendance-lab-preflight.mjs";

const config = {
  WA_AKG_LAB_RUNNER: "true",
  WA_AKG_ALLOW_LAB_INTEGRATION_TESTS: "true",
  WA_AKG_LAB_CONFIRM_TARGET: "wa_akg_homolog",
  WA_AKG_LAB_DATABASE_URL: "mysql://wa_akg_lab:synthetic@127.0.0.1:3306/wa_akg_homolog",
};

async function fixture(source) {
  const root = await mkdtemp(join(tmpdir(), "wa-akg-preflight-test-"));
  const client = join(root, "client.mjs");
  await writeFile(client, source);
  let cleaned = false;
  return {
    get cleaned() { return cleaned; },
    generate: async () => ({
      clientUrl: pathToFileURL(client).href,
      async cleanup() { cleaned = true; await rm(root, { recursive: true }); },
    }),
  };
}

test("preflight returns a client only after verifying the exact database identity", async () => {
  const fake = await fixture(`
    export class PrismaClient {
      async $connect() {}
      async $queryRaw() {
        return [{ databaseName: "wa_akg_homolog", currentUser: "wa_akg_lab@127.0.0.1", serverPort: 3306n }];
      }
      async $disconnect() {}
    }
  `);
  const handle = await openVerifiedLabClient(config, fake.generate);
  assert.equal(fake.cleaned, false);
  await handle.close();
  assert.equal(fake.cleaned, true);
});

test("wrong identity fails closed and cleans up the isolated client", async () => {
  const fake = await fixture(`
    export class PrismaClient {
      async $connect() {}
      async $queryRaw() { return [{ databaseName: "wrong", currentUser: "wrong", serverPort: 3306 }]; }
      async $disconnect() {}
    }
  `);
  await assert.rejects(openVerifiedLabClient(config, fake.generate), /CONNECTED_DATABASE_IDENTITY_MISMATCH/);
  assert.equal(fake.cleaned, true);
});

test("connection errors do not expose the database URL or credentials", async () => {
  const fake = await fixture(`
    export class PrismaClient {
      async $connect() { throw new Error("synthetic-secret database url"); }
      async $disconnect() {}
    }
  `);
  await assert.rejects(openVerifiedLabClient(config, fake.generate), error => {
    assert.match(error.message, /LAB_INTEGRATION_PRECHECK_FAILED:PREFLIGHT_FAILED/);
    assert.doesNotMatch(error.message, /synthetic-secret/);
    return true;
  });
  assert.equal(fake.cleaned, true);
});

test("preflight rejects ambiguous identity rows", async () => {
  const fake = await fixture(`
    export class PrismaClient {
      async $connect() {}
      async $queryRaw() { return []; }
      async $disconnect() {}
    }
  `);
  await assert.rejects(openVerifiedLabClient(config, fake.generate), /IDENTITY_ROW_COUNT/);
  assert.equal(fake.cleaned, true);
});

test("preflight rejects operational configuration before generating a client", async () => {
  let generated = false;
  await assert.rejects(openVerifiedLabClient({ ...config, DATABASE_URL: "" }, async () => {
    generated = true;
  }), /OPERATIONAL_DATABASE_ENV_PRESENT/);
  assert.equal(generated, false);
});
