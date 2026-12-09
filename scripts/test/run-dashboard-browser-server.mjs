import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const safeEnvironmentKeys = new Set([
  "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
].map(key => key.toLowerCase()));
for (const key of Object.keys(process.env)) {
  if (!safeEnvironmentKeys.has(key.toLowerCase())) delete process.env[key];
}

function isEnvFile(target) {
  return path.basename(String(target)).startsWith(".env");
}

function missingEnvFile() {
  const error = new Error("Environment files are disabled in the dashboard browser fixture.");
  error.code = "ENOENT";
  return error;
}

const originalStatSync = fs.statSync;
const originalReadFileSync = fs.readFileSync;
const originalExistsSync = fs.existsSync;
const originalAccessSync = fs.accessSync;
const originalReadFile = fs.promises.readFile.bind(fs.promises);
const originalStat = fs.promises.stat.bind(fs.promises);
const originalAccess = fs.promises.access.bind(fs.promises);
fs.statSync = (target, ...args) => isEnvFile(target) ? (() => { throw missingEnvFile(); })() : originalStatSync(target, ...args);
fs.readFileSync = (target, ...args) => isEnvFile(target) ? (() => { throw missingEnvFile(); })() : originalReadFileSync(target, ...args);
fs.existsSync = target => isEnvFile(target) ? false : originalExistsSync(target);
fs.accessSync = (target, ...args) => isEnvFile(target) ? (() => { throw missingEnvFile(); })() : originalAccessSync(target, ...args);
fs.promises.readFile = (target, ...args) => isEnvFile(target) ? Promise.reject(missingEnvFile()) : originalReadFile(target, ...args);
fs.promises.stat = (target, ...args) => isEnvFile(target) ? Promise.reject(missingEnvFile()) : originalStat(target, ...args);
fs.promises.access = (target, ...args) => isEnvFile(target) ? Promise.reject(missingEnvFile()) : originalAccess(target, ...args);
syncBuiltinESMExports();

const portProbe = net.createServer();
await new Promise((resolve, reject) => {
  portProbe.once("error", reject);
  portProbe.listen(0, "127.0.0.1", resolve);
});
const address = portProbe.address();
if (!address || typeof address === "string") throw new Error("Could not allocate a loopback port.");
await new Promise(resolve => portProbe.close(resolve));

process.env.NODE_ENV = "test";
process.env.WA_AKG_TEST_MODE = "true";
process.env.WA_AKG_BROWSER_TEST_MODE = "true";
process.env.HOSTNAME = "127.0.0.1";
process.env.PORT = String(address.port);
process.env.AUTH_SECRET = "synthetic-browser-only-secret-not-for-authentication";
process.env.NEXTAUTH_SECRET = process.env.AUTH_SECRET;
process.env.NEXTAUTH_URL = `http://127.0.0.1:${address.port}`;
process.env.NEXT_PUBLIC_APP_URL = `http://127.0.0.1:${address.port}`;
process.env.NEXT_TELEMETRY_DISABLED = "1";

await import("./block-network-loopback.mjs");
const allowLoopbackPort = globalThis.__waAkgAllowLoopbackPort;
if (typeof allowLoopbackPort !== "function") throw new Error("Loopback network guard is unavailable.");
allowLoopbackPort(address.port);

await import("../next-server-bootstrap.mjs");
const url = `http://127.0.0.1:${address.port}/dashboard/chat`;
console.log(`DASHBOARD_BROWSER_FIXTURE_URL=http://127.0.0.1:${address.port}/browser-test/login?user=owner`);
console.log("Environment-file reads are blocked; outbound network is disabled.");

async function waitForServer() {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const available = await new Promise(resolve => {
      const request = http.get(url, response => {
        response.resume();
        resolve(response.statusCode !== undefined);
      });
      request.setTimeout(1_000, () => request.destroy());
      request.on("error", () => resolve(false));
    });
    if (available) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("Local Next.js fixture did not become ready.");
}

await waitForServer();
console.log("DASHBOARD_BROWSER_FIXTURE_READY");
