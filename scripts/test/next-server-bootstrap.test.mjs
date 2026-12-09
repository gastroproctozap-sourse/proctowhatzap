import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync("scripts/next-server-bootstrap.mjs", "utf8");
const modeSetup = source.match(/const mode = process\.argv\[2\];\r?\nif \(mode\) \{\r?\n  process\.env\.NODE_ENV = mode;\r?\n\}/)?.[0];
assert.ok(modeSetup, "bootstrap must apply an explicit mode before importing the server");
const envLoadIndex = source.indexOf("loadEnvConfig(process.cwd(), process.env.NODE_ENV !== \"production\");");
const serverImportIndex = source.indexOf('await import("../src/server/index.ts");');
assert.ok(envLoadIndex >= 0 && envLoadIndex < serverImportIndex, "bootstrap must load env before importing the server");

function resultingNodeEnv(mode, initial) {
  const process = { argv: ["node", "bootstrap", mode], env: {} };
  if (initial !== undefined) process.env.NODE_ENV = initial;
  vm.runInNewContext(modeSetup, { process });
  return process.env.NODE_ENV;
}

test("explicit bootstrap mode overrides inherited NODE_ENV", () => {
  assert.equal(resultingNodeEnv("development", "production"), "development");
  assert.equal(resultingNodeEnv("production", "development"), "production");
});

test("no explicit bootstrap mode preserves inherited NODE_ENV", () => {
  assert.equal(resultingNodeEnv(undefined, "test"), "test");
  assert.equal(resultingNodeEnv(undefined, undefined), undefined);
});
