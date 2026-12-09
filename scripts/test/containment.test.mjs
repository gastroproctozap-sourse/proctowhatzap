import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { integrationAuthorizationError, integrationTests, safeTestGroups, safeTests } from "./safe-test-manifest.mjs";

test("safe suite is a fixed allowlist and excludes integrations", () => {
  assert.ok(safeTests.length > 0);
  assert.equal(new Set(safeTests).size, safeTests.length);
  assert.deepEqual(safeTests, Object.values(safeTestGroups).flat());
  assert.ok(!safeTests.includes(integrationTests["clinic-identification-api"].file));
  assert.ok(!safeTests.includes(integrationTests["clinic-identification-sql"].file));
  assert.ok(!safeTests.includes(integrationTests["supabase-database"].file));
  assert.ok(safeTests.every(file => !/identification-api|identification-sql/.test(file)));
});

test("integrated tests require explicit integration and persistent-write opt-ins", () => {
  assert.match(integrationAuthorizationError("clinic-identification-sql", {}), /WA_AKG_ALLOW_INTEGRATION_TESTS/);
  assert.equal(integrationAuthorizationError("clinic-identification-sql", { WA_AKG_ALLOW_INTEGRATION_TESTS: "true" }), null);
  assert.match(integrationAuthorizationError("clinic-identification-api", { WA_AKG_ALLOW_INTEGRATION_TESTS: "true" }), /WA_AKG_ALLOW_PERSISTENT_TEST_WRITES/);
  assert.match(integrationAuthorizationError("supabase-database", { WA_AKG_ALLOW_INTEGRATION_TESTS: "true" }), /WA_AKG_ALLOW_PERSISTENT_TEST_WRITES/);
  assert.equal(integrationAuthorizationError("clinic-identification-api", {
    WA_AKG_ALLOW_INTEGRATION_TESTS: "true",
    WA_AKG_ALLOW_PERSISTENT_TEST_WRITES: "true",
  }), null);
  assert.match(integrationAuthorizationError("unknown", {}), /Unknown integration test/);
});

test("direct integrated test execution requires the same opt-ins", async () => {
  const [httpIntegration, sqlIntegration] = await Promise.all([
    readFile(new URL("../clinic/identification-api.test.cjs", import.meta.url), "utf8"),
    readFile(new URL("../clinic/identification-sql.test.cjs", import.meta.url), "utf8"),
  ]);
  assert.match(httpIntegration, /WA_AKG_ALLOW_INTEGRATION_TESTS/);
  assert.match(httpIntegration, /WA_AKG_ALLOW_PERSISTENT_TEST_WRITES/);
  assert.ok(httpIntegration.indexOf("WA_AKG_ALLOW_PERSISTENT_TEST_WRITES") < httpIntegration.indexOf("loadEnvConfig"));
  assert.match(sqlIntegration, /WA_AKG_ALLOW_INTEGRATION_TESTS/);
  const supabaseSqlIntegration = await readFile(new URL("../supabase/database.test.sql", import.meta.url), "utf8");
  assert.match(supabaseSqlIntegration, /WA_AKG_ALLOW_INTEGRATION_TESTS/);
  assert.match(supabaseSqlIntegration, /WA_AKG_ALLOW_PERSISTENT_TEST_WRITES/);
});

test("test mode disables automatic and server-side update checks", async () => {
  const [client, route, layout] = await Promise.all([
    readFile(new URL("../../src/components/dashboard/update-checker.tsx", import.meta.url), "utf8"),
    readFile(new URL("../../src/app/api/system/check-updates/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../../src/app/dashboard/layout.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(client, /if \(!enabled\) return/);
  assert.match(layout, /WA_AKG_TEST_MODE !== "true"/);
  assert.match(layout, /<UpdateChecker enabled=\{updateChecksEnabled\} \/>/);
  assert.match(route, /WA_AKG_TEST_MODE === "true"/);
  const handler = route.match(/export async function POST\([\s\S]*$/)?.[0] || "";
  assert.ok(handler.indexOf("WA_AKG_TEST_MODE") < handler.indexOf("getAuthenticatedUser"));
  assert.ok(handler.indexOf("WA_AKG_TEST_MODE") < handler.indexOf("getLatestRelease"));
  assert.ok(handler.indexOf("WA_AKG_TEST_MODE") < handler.indexOf("prisma.notification.create"));
});

test("safe runner pins the allowlist and starts with network blocking and sanitized env", async () => {
  const runner = await readFile(new URL("./run-safe-tests.mjs", import.meta.url), "utf8");
  assert.match(runner, /safeTests/);
  assert.match(runner, /block-network\.mjs/);
  assert.match(runner, /WA_AKG_TEST_MODE = "true"/);
  assert.doesNotMatch(runner, /loadEnvConfig|dotenv/);
  assert.doesNotMatch(runner, /USERPROFILE|APPDATA|LOCALAPPDATA|DATABASE_URL|ADMIN_PASSWORD/);
});

test("network guard blocks fetch and common Node HTTP clients", async () => {
  await import("./block-network.mjs");
  assert.throws(() => fetch("https://example.invalid"), /NETWORK_DISABLED_IN_SAFE_TESTS/);
  assert.throws(() => http.request("https://example.invalid"), /NETWORK_DISABLED_IN_SAFE_TESTS/);
  assert.throws(() => https.request("https://example.invalid"), /NETWORK_DISABLED_IN_SAFE_TESTS/);
  assert.throws(() => net.connect({ host: "example.invalid", port: 443 }), /NETWORK_DISABLED_IN_SAFE_TESTS/);
  assert.throws(() => tls.connect({ host: "example.invalid", port: 443 }), /NETWORK_DISABLED_IN_SAFE_TESTS/);
});
