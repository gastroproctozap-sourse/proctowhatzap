import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";

function load(path, dependencies = {}) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleObject = { exports: {} };
  runInNewContext(output, {
    module: moduleObject, exports: moduleObject.exports, process, console, setTimeout, global: {},
    require(name) {
      if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  });
  return moduleObject.exports;
}

const runtime = load("src/lib/runtime-mode.ts");
const names = [
  "NODE_ENV", "WA_AKG_TEST_MODE", "WA_AKG_ISOLATED_DEV_MODE",
  "WA_AKG_SCHEDULER_ENABLED", "WA_AKG_TF02_WHATSAPP_ENABLED",
  "WA_AKG_TF02_ACCOUNT_PHONE", "WA_AKG_TF02_CONTACT_PHONE",
];

function withEnvironment(values, action) {
  const saved = new Map(names.map(name => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, values);
  return Promise.resolve().then(action).finally(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

const valid = {
  NODE_ENV: "development",
  WA_AKG_ISOLATED_DEV_MODE: "true",
  WA_AKG_TF02_ACCOUNT_PHONE: "15550000001",
  WA_AKG_TF02_CONTACT_PHONE: "15550000002",
};

test("isolated mode always disables scheduler, including when legacy flag is enabled", async () => {
  for (const scheduler of ["true", "false", ""]) {
    await withEnvironment({ ...valid, WA_AKG_SCHEDULER_ENABLED: scheduler }, () => {
      assert.equal(runtime.isScheduledSendingEnabled(), false);
    });
  }
  await withEnvironment({ WA_AKG_SCHEDULER_ENABLED: "true" }, () => {
    assert.equal(runtime.isScheduledSendingEnabled(), true);
  });
});

test("isolated startup fails closed for missing, invalid, identical and complete configuration", async () => {
  for (const [environment, error] of [
    [{ ...valid, WA_AKG_TF02_ACCOUNT_PHONE: "" }, /CONFIGURATION_INVALID/],
    [{ ...valid, WA_AKG_TF02_CONTACT_PHONE: "abc15550000002" }, /CONFIGURATION_INVALID/],
    [{ ...valid, WA_AKG_TF02_CONTACT_PHONE: valid.WA_AKG_TF02_ACCOUNT_PHONE }, /CONFIGURATION_INVALID/],
    [{ ...valid, NODE_ENV: "production" }, /PRODUCTION_BLOCKED/],
    [valid, /TRANSPORT_NOT_CONTAINED/],
  ]) {
    await withEnvironment(environment, () => {
      for (const operation of ["loadWhatsAppSessions", "startWhatsAppSession", "restartWhatsAppSession"]) {
        assert.throws(() => runtime.assertOperationalMode(operation, "new-session"), error);
      }
    });
  }
});

test("invalid flag values and simultaneous controlled mode do not bypass containment", async () => {
  for (const flag of ["TRUE", " true", "", "1"]) {
    await withEnvironment({ ...valid, WA_AKG_ISOLATED_DEV_MODE: flag }, () => {
      assert.equal(runtime.isIsolatedDevMode(), true);
      assert.throws(() => runtime.assertOperationalMode("startWhatsAppSession", "new-session"), /TRANSPORT_NOT_CONTAINED/);
    });
  }
  await withEnvironment({ ...valid, WA_AKG_TEST_MODE: "true", WA_AKG_TF02_WHATSAPP_ENABLED: "true" }, () => {
    assert.throws(() => runtime.assertOperationalMode("startWhatsAppSession", runtime.TF02_SECOND_FRESH_TEST_SESSION_ID), /TRANSPORT_NOT_CONTAINED/);
  });
  await withEnvironment({ WA_AKG_ISOLATED_DEV_MODE: "false" }, () => {
    assert.equal(runtime.isIsolatedDevMode(), false);
  });
});

test("direct instance initialization is blocked before database, auth or Baileys", async () => {
  for (const environment of [
    valid,
    { ...valid, WA_AKG_TEST_MODE: "true", WA_AKG_TF02_WHATSAPP_ENABLED: "true" },
  ]) await withEnvironment(environment, async () => {
    const calls = [];
    const dependencies = {
      "@whiskeysockets/baileys": { default: () => { calls.push("socket"); } },
      "@/lib/prisma": { prisma: { session: { findUnique: async () => { calls.push("database"); } } } },
      "./auth/usePrismaAuthState": {},
      "socket.io": {},
      pino: { default: () => ({}) },
      "./store": {},
      "./store/groups": {},
      "./store/contacts": {},
      "./store/ppguard": {},
      "./antispam": {},
      "@/lib/logger": {},
      "@/lib/runtime-mode": runtime,
    };
    const { WhatsAppInstance } = load("src/modules/whatsapp/instance.ts", dependencies);
    const instance = new WhatsAppInstance(runtime.TF02_SECOND_FRESH_TEST_SESSION_ID, "owner", {});
    await assert.rejects(instance.init(), /TRANSPORT_NOT_CONTAINED/);
    assert.equal(instance.socket, null);
    assert.deepEqual(calls, []);
  });
});

test("manager load, start and restart are blocked before database or instance construction", async () => {
  await withEnvironment(valid, async () => {
    const calls = [];
    const dependencies = {
      "@/lib/prisma": { prisma: { session: {
        findMany: async () => { calls.push("database"); },
        findUnique: async () => { calls.push("database"); },
      } } },
      "./instance": { WhatsAppInstance: class { constructor() { calls.push("instance"); } } },
      "socket.io": {},
      "@/lib/logger": { logger: {} },
      "@/lib/runtime-mode": runtime,
    };
    const { WhatsAppManager } = load("src/modules/whatsapp/manager.ts", dependencies);
    const manager = WhatsAppManager.getInstance();
    await assert.rejects(manager.loadSessions(), /TRANSPORT_NOT_CONTAINED/);
    await assert.rejects(manager.startSession("new-session"), /TRANSPORT_NOT_CONTAINED/);
    await assert.rejects(manager.restartSession("new-session"), /TRANSPORT_NOT_CONTAINED/);
    assert.deepEqual(calls, []);
  });
});

test("normal mode and TF-02 retain their pre-existing startup rules", async () => {
  await withEnvironment({}, () => {
    assert.doesNotThrow(() => runtime.assertOperationalMode("startWhatsAppSession", "new-session"));
  });
  await withEnvironment({
    ...valid, NODE_ENV: "test", WA_AKG_ISOLATED_DEV_MODE: "false",
    WA_AKG_TEST_MODE: "true", WA_AKG_TF02_WHATSAPP_ENABLED: "true",
  }, () => {
    assert.doesNotThrow(() => runtime.assertOperationalMode("startWhatsAppSession", runtime.TF02_SECOND_FRESH_TEST_SESSION_ID));
    assert.throws(() => runtime.assertOperationalMode("startWhatsAppSession", "new-session"), /CONTROLLED_TEST_MODE/);
  });
});
