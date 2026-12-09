import { spawnSync } from "node:child_process";

const env = {};
for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT"]) {
  if (process.env[key]) env[key] = process.env[key];
}
env.NODE_ENV = "test";
env.WA_AKG_TEST_MODE = "true";

const result = spawnSync(process.execPath, [
  "--import", "tsx",
  "--import", "./scripts/test/block-network-loopback.mjs",
  "--test",
  "scripts/server/socket.integration.test.ts",
], { cwd: process.cwd(), env, stdio: "inherit" });

if (result.error) {
  console.error("Could not start the loopback-only Socket.IO tests.");
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
