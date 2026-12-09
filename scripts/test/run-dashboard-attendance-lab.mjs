import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import {
  LAB_DATABASE_IDENTITY,
  assertNoOperationalDatabaseEnv,
  resolveLabConfig,
} from "../whatsapp/attendance-prisma-lab-config.mjs";

export function createLabEnvironment(parent, databaseUrl) {
  assertSafeParent(parent);
  if (typeof databaseUrl !== "string" || databaseUrl.length === 0) {
    throw new Error("LAB_INTEGRATION_BLOCKED:LAB_URL_REQUIRED");
  }
  const child = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT"]) {
    if (parent[key]) child[key] = parent[key];
  }
  child.WA_AKG_LAB_DATABASE_URL = databaseUrl;
  child.WA_AKG_LAB_RUNNER = "true";
  child.WA_AKG_ALLOW_LAB_INTEGRATION_TESTS = "true";
  child.WA_AKG_LAB_CONFIRM_TARGET = LAB_DATABASE_IDENTITY.database;
  child.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY = randomBytes(32).toString("base64");
  child.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION = "1";
  child.WA_AKG_ATTENDANCE_HISTORY_KEY_V1 = child.WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY;
  child.AUTH_SECRET = randomBytes(32).toString("base64url");
  resolveLabConfig(child, { requireRunner: true });
  return child;
}

function assertSafeParent(parent) {
  assertNoOperationalDatabaseEnv(parent);
  if (parent.WA_AKG_TEST_MODE === "true") {
    throw new Error("LAB_INTEGRATION_BLOCKED:SAFE_TEST_MODE");
  }
}

export function hiddenPrompt() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("LAB_INTEGRATION_BLOCKED:INTERACTIVE_TERMINAL_REQUIRED");
  }
  return new Promise((resolve, reject) => {
    let muted = false;
    const output = new Writable({
      write(chunk, encoding, callback) {
        if (!muted) process.stdout.write(chunk, encoding);
        callback();
      },
    });
    const rl = createInterface({ input: process.stdin, output, terminal: true });
    rl.once("SIGINT", () => {
      rl.close();
      reject(new Error("LAB_INTEGRATION_BLOCKED:INPUT_CANCELLED"));
    });
    rl.question("URL do laboratório (entrada oculta): ", answer => {
      muted = false;
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

export async function prepareLabEnvironment(parent, prompt = hiddenPrompt) {
  assertSafeParent(parent);
  const url = parent.WA_AKG_LAB_DATABASE_URL === undefined
    ? await prompt()
    : parent.WA_AKG_LAB_DATABASE_URL;
  return createLabEnvironment(parent, url);
}

async function main() {
  if (
    process.argv.length !== 4 ||
    process.argv[2] !== "--confirm-target" ||
    process.argv[3] !== LAB_DATABASE_IDENTITY.database
  ) {
    throw new Error("LAB_INTEGRATION_BLOCKED:INVALID_RUNNER_ARGUMENTS");
  }
  assertSafeParent(process.env);
  if (process.env.WA_AKG_LAB_DATABASE_URL !== undefined) {
    createLabEnvironment(process.env, process.env.WA_AKG_LAB_DATABASE_URL);
  } else if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("LAB_INTEGRATION_BLOCKED:INTERACTIVE_TERMINAL_REQUIRED");
  }
  throw new Error("LAB_INTEGRATION_BLOCKED:BROWSER_INTEGRATION_NOT_IMPLEMENTED");
}

if (typeof process.argv[1] === "string" && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error instanceof Error && /^LAB_INTEGRATION_BLOCKED:[A-Z_]+$/.test(error.message)
      ? error.message
      : "LAB_INTEGRATION_BLOCKED:RUNNER_FAILED");
    process.exitCode = 1;
  });
}
