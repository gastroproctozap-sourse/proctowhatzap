import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createLabEnvironment, prepareLabEnvironment } from "./run-dashboard-attendance-lab.mjs";
import historyKeyModule from "../../src/modules/whatsapp/ai/attendance-history-key.ts";

const syntheticUrl = "mysql://wa_akg_lab:synthetic%40password@127.0.0.1:3306/wa_akg_homolog";

test("isolated lab settings are pinned and synthetic history keys are unique", () => {
  const parent = { PATH: "synthetic", SECRET: "must-not-be-inherited" };
  const first = createLabEnvironment(parent, syntheticUrl);
  const second = createLabEnvironment(parent, syntheticUrl);
  const url = new URL(first.WA_AKG_LAB_DATABASE_URL);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "3306");
  assert.equal(url.username, "wa_akg_lab");
  assert.equal(url.pathname, "/wa_akg_homolog");
  assert.equal(decodeURIComponent(url.password), "synthetic@password");
  assert.equal(first.SECRET, undefined);
  assert.equal(first.WA_AKG_LAB_RUNNER, "true");
  assert.equal(first.DATABASE_URL, undefined);
  assert.equal(Buffer.from(first.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY, "base64").length, 32);
  assert.notEqual(first.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY, second.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY);
  assert.equal(first.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION, "1");
  assert.equal(first.WA_AKG_ATTENDANCE_HISTORY_KEY_V1, first.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY);
  const historyKey = historyKeyModule.getAttendanceHistoryKey(first);
  assert.equal(historyKey.keyVersion, 1);
  assert.deepEqual(Buffer.from(historyKey.key), Buffer.from(first.WA_AKG_ATTENDANCE_HISTORY_KEY_V1, "base64"));
  assert.ok(Buffer.byteLength(first.AUTH_SECRET) >= 32);
  assert.notEqual(first.AUTH_SECRET, second.AUTH_SECRET);
});

test("runner rejects operational database settings and invalid lab URLs", () => {
  assert.throws(() => createLabEnvironment({ DATABASE_URL: "" }, syntheticUrl), /OPERATIONAL_DATABASE_ENV_PRESENT/);
  assert.throws(() => createLabEnvironment({ WA_AKG_TEST_MODE: "true" }, syntheticUrl), /SAFE_TEST_MODE/);
  assert.throws(() => createLabEnvironment({}, ""), /LAB_URL_REQUIRED/);
  assert.throws(() => createLabEnvironment({}, syntheticUrl.replace("wa_akg_homolog", "whatzap")), /LAB_URL_IDENTITY_MISMATCH/);
});

test("lab URL is requested once only when absent and never bypasses validation", async () => {
  let calls = 0;
  const prompt = async () => { calls++; return syntheticUrl; };
  await prepareLabEnvironment({}, prompt);
  assert.equal(calls, 1);
  await prepareLabEnvironment({ WA_AKG_LAB_DATABASE_URL: syntheticUrl }, prompt);
  assert.equal(calls, 1);
  await assert.rejects(prepareLabEnvironment({ DATABASE_URL: "" }, prompt), /OPERATIONAL_DATABASE_ENV_PRESENT/);
  await assert.rejects(prepareLabEnvironment({ WA_AKG_TEST_MODE: "true" }, prompt), /SAFE_TEST_MODE/);
  assert.equal(calls, 1);
});

test("runner rejects password arguments and fails closed without an interactive terminal", () => {
  for (const args of [
    ["--confirm-target", "wa_akg_homolog", "--db-password", "not-a-real-secret"],
    ["--confirm-target", "wa_akg_homolog", "--start-server", "--skip-backend-tests"],
    ["--confirm-target", "wa_akg_homolog"],
  ]) {
    const result = spawnSync(process.execPath, ["scripts/test/run-dashboard-attendance-lab.mjs", ...args], {
      cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /LAB_INTEGRATION_BLOCKED:/);
    if (args.length === 2) {
      assert.match(result.stderr, /INTERACTIVE_TERMINAL_REQUIRED/);
      assert.doesNotMatch(result.stdout + result.stderr, /URL do laboratório/);
    }
    assert.doesNotMatch(result.stdout + result.stderr, /not-a-real-secret/);
  }
});

test("validated URL still cannot start the unfinished integration", () => {
  const result = spawnSync(process.execPath, [
    "scripts/test/run-dashboard-attendance-lab.mjs", "--confirm-target", "wa_akg_homolog",
  ], {
    cwd: process.cwd(), encoding: "utf8",
    env: { PATH: process.env.PATH, WA_AKG_LAB_DATABASE_URL: syntheticUrl },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /BROWSER_INTEGRATION_NOT_IMPLEMENTED/);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic/);
});

test("run identifiers and self-declared isolation cannot unlock the integration", () => {
  const result = spawnSync(process.execPath, [
    "scripts/test/run-dashboard-attendance-lab.mjs", "--confirm-target", "wa_akg_homolog",
  ], {
    cwd: process.cwd(), encoding: "utf8",
    env: {
      PATH: process.env.PATH, WA_AKG_LAB_DATABASE_URL: syntheticUrl,
      WA_AKG_LAB_RUN_ID: "0123456789abcdef0123456789abcdef",
      WA_AKG_LAB_ISOLATED: "true",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /BROWSER_INTEGRATION_NOT_IMPLEMENTED/);
  assert.doesNotMatch(result.stdout + result.stderr, /synthetic/);
});

test("invalid targets and operational settings fail before interactive input", () => {
  for (const [extra, expected] of [
    [{ DATABASE_URL: "operational-sentinel" }, /OPERATIONAL_DATABASE_ENV_PRESENT/],
    [{ WA_AKG_LAB_DATABASE_URL: syntheticUrl.replace("wa_akg_homolog", "whatzap") }, /LAB_URL_IDENTITY_MISMATCH/],
  ]) {
    const result = spawnSync(process.execPath, [
      "scripts/test/run-dashboard-attendance-lab.mjs", "--confirm-target", "wa_akg_homolog",
    ], { cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH, ...extra } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic|operational-sentinel/);
  }
});
