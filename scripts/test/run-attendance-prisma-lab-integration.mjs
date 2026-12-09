import { Buffer } from "node:buffer";
import { mkdtemp, readFile, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertNoOperationalDatabaseEnv,
  LabIntegrationGuardError,
  LAB_DATABASE_IDENTITY,
  resolveLabConfig,
} from "../whatsapp/attendance-prisma-lab-config.mjs";

const PROJECT_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const LAB_PRISMA_CLIENT_URL_ENV = "WA_AKG_LAB_PRISMA_CLIENT_URL";
const LAB_HISTORY_KEY_ENV = "WA_AKG_LAB_SYNTHETIC_ATTENDANCE_HISTORY_KEY";
const ISOLATED_DATASOURCE_URL =
  "mysql://lab-placeholder:offline-only@192.0.2.1:3306/lab_placeholder";

const SYSTEM_ENV_KEYS = [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "ComSpec",
  "PATHEXT",
];

export function validateRunnerInvocation(args, env) {
  const includeSessionDelete = args.includes("--include-session-delete-test");
  const expectedArgs = includeSessionDelete
    ? ["--confirm-target", LAB_DATABASE_IDENTITY.database, "--include-session-delete-test"]
    : ["--confirm-target", LAB_DATABASE_IDENTITY.database];
  if (
    args.length !== expectedArgs.length ||
    expectedArgs.some((arg, index) => args[index] !== arg)
  ) {
    throw new Error("LAB_INTEGRATION_BLOCKED:INVALID_RUNNER_ARGUMENTS");
  }
  if (
    (env.WA_AKG_ALLOW_LAB_SESSION_DELETE_TESTS === "true") !==
    includeSessionDelete
  ) {
    throw new Error("LAB_INTEGRATION_BLOCKED:SESSION_DELETE_OPT_IN_MISMATCH");
  }
  return {
    config: resolveLabConfig(env),
    includeSessionDelete,
  };
}

export function createChildEnvironment(
  parentEnv,
  config,
  includeSessionDelete,
  isolatedClientUrl,
  syntheticHistoryKey,
) {
  if (
    typeof isolatedClientUrl !== "string" ||
    !isolatedClientUrl.startsWith("file:")
  ) {
    throw new LabIntegrationGuardError("ISOLATED_PRISMA_CLIENT_REQUIRED");
  }
  if (typeof syntheticHistoryKey !== "string") {
    throw new LabIntegrationGuardError("SYNTHETIC_HISTORY_KEY_REQUIRED");
  }
  const historyKeyBytes = Buffer.from(syntheticHistoryKey, "base64");
  if (
    historyKeyBytes.byteLength < 32 ||
    historyKeyBytes.toString("base64") !== syntheticHistoryKey
  ) {
    throw new LabIntegrationGuardError("SYNTHETIC_HISTORY_KEY_INVALID");
  }
  const childEnv = {};
  for (const key of SYSTEM_ENV_KEYS) {
    if (parentEnv[key]) childEnv[key] = parentEnv[key];
  }
  childEnv.NODE_ENV = "test";
  childEnv.WA_AKG_LAB_RUNNER = "true";
  childEnv.WA_AKG_ALLOW_LAB_INTEGRATION_TESTS = "true";
  childEnv.WA_AKG_LAB_CONFIRM_TARGET = LAB_DATABASE_IDENTITY.database;
  childEnv.WA_AKG_LAB_DATABASE_URL = config.databaseUrl;
  childEnv[LAB_PRISMA_CLIENT_URL_ENV] = isolatedClientUrl;
  childEnv[LAB_HISTORY_KEY_ENV] = syntheticHistoryKey;
  if (includeSessionDelete) {
    childEnv.WA_AKG_ALLOW_LAB_SESSION_DELETE_TESTS = "true";
  }
  return childEnv;
}

function createIsolatedSchema(schema) {
  const datasourcePattern =
    /^([ \t]*url[ \t]*=[ \t]*)env\("DATABASE_URL"\)([ \t]*)(\r?)$/gm;
  const datasourceMatches = [...schema.matchAll(datasourcePattern)];
  if (datasourceMatches.length !== 1) {
    throw new LabIntegrationGuardError("ISOLATED_PRISMA_SCHEMA_UNEXPECTED");
  }

  let isolatedSchema = schema.replace(
    datasourcePattern,
    `$1"${ISOLATED_DATASOURCE_URL}"$2$3`,
  );
  const generatorPattern = /generator\s+client\s*\{[\s\S]*?\n[ \t]*\}/;
  const generatorMatch = isolatedSchema.match(generatorPattern);
  if (!generatorMatch || /\boutput\s*=/.test(generatorMatch[0])) {
    throw new LabIntegrationGuardError("ISOLATED_PRISMA_GENERATOR_UNEXPECTED");
  }

  const newline = generatorMatch[0].includes("\r\n") ? "\r\n" : "\n";
  const closingBrace = generatorMatch[0].lastIndexOf("}");
  const generatorBody = generatorMatch[0]
    .slice(0, closingBrace)
    .replace(/\r?\n[ \t]*$/, "");
  const isolatedGenerator =
    `${generatorBody}${newline}  output = "./client"${newline}}`;
  isolatedSchema = isolatedSchema.replace(
    generatorMatch[0],
    isolatedGenerator,
  );
  if (/\benv\s*\(/i.test(isolatedSchema)) {
    throw new LabIntegrationGuardError("ISOLATED_PRISMA_SCHEMA_ENV_UNEXPECTED");
  }
  return isolatedSchema;
}

function createPrismaGenerationEnvironment(env, networkBlockerPath) {
  const generationEnv = {};
  for (const key of SYSTEM_ENV_KEYS) {
    if (env[key]) generationEnv[key] = env[key];
  }
  generationEnv.CHECKPOINT_DISABLE = "1";
  const preloadPath = networkBlockerPath.replaceAll("\\", "/");
  generationEnv.NODE_OPTIONS = `--require="${preloadPath}"`;
  return generationEnv;
}

async function removeIsolatedClientDirectory(root) {
  try {
    await rmdir(join(root, "node_modules"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  try {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch (error) {
    const code =
      typeof error?.code === "string" && /^[A-Z0-9_]{1,32}$/.test(error.code)
        ? error.code
        : "UNKNOWN";
    throw new LabIntegrationGuardError(
      `ISOLATED_PRISMA_CLEANUP_${code}`,
    );
  }
}

export async function createIsolatedPrismaClient(env = process.env) {
  assertNoOperationalDatabaseEnv(env);
  const root = await mkdtemp(join(tmpdir(), "wa-akg-prisma-lab-"));
  try {
    const schemaPath = resolve(PROJECT_ROOT, "prisma", "schema.prisma");
    const schema = await readFile(schemaPath, "utf8");
    await writeFile(
      join(root, "package.json"),
      '{"name":"wa-akg-prisma-lab-client","private":true}\n',
      "utf8",
    );
    await writeFile(
      join(root, "schema.prisma"),
      createIsolatedSchema(schema),
      "utf8",
    );
    const networkBlockerPath = join(root, "block-network.cjs");
    await writeFile(
      networkBlockerPath,
      [
        'const net = require("node:net");',
        'const tls = require("node:tls");',
        'const http = require("node:http");',
        'const https = require("node:https");',
        'const blocked = () => { throw new Error("LAB_INTEGRATION_BLOCKED:OFFLINE_NETWORK_ACCESS"); };',
        "net.connect = blocked;",
        "net.createConnection = blocked;",
        "net.Socket.prototype.connect = blocked;",
        "tls.connect = blocked;",
        "http.request = blocked;",
        "http.get = blocked;",
        "https.request = blocked;",
        "https.get = blocked;",
        "globalThis.fetch = blocked;",
        "",
      ].join("\n"),
      "utf8",
    );
    await symlink(
      resolve(PROJECT_ROOT, "node_modules"),
      join(root, "node_modules"),
      "junction",
    );

    const prismaCli = resolve(
      PROJECT_ROOT,
      "node_modules",
      "prisma",
      "build",
      "index.js",
    );
    const generation = spawnSync(
      process.execPath,
      [prismaCli, "generate", "--schema", join(root, "schema.prisma")],
      {
        cwd: root,
        env: createPrismaGenerationEnvironment(
          process.env,
          networkBlockerPath,
        ),
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    if (generation.error || generation.status !== 0) {
      throw new LabIntegrationGuardError("ISOLATED_PRISMA_GENERATION_FAILED");
    }

    const clientIndex = join(root, "client", "index.js");
    const generatedClient = await readFile(clientIndex, "utf8");
    const envPaths = generatedClient.match(
      /"relativeEnvPaths"\s*:\s*\{([^}]*)\}/,
    );
    const rootEnvPath = envPaths?.[1].match(
      /"rootEnvPath"\s*:\s*(null|"[^"]*")/,
    );
    const schemaEnvPath = envPaths?.[1].match(
      /"schemaEnvPath"\s*:\s*(null|"[^"]*")/,
    );
    if (
      !rootEnvPath ||
      rootEnvPath[1] !== "null" ||
      (schemaEnvPath && schemaEnvPath[1] !== "null")
    ) {
      throw new LabIntegrationGuardError("ISOLATED_PRISMA_ENV_PATHS_UNEXPECTED");
    }
    assertNoOperationalDatabaseEnv(env);

    return {
      clientUrl: pathToFileURL(clientIndex).href,
      async cleanup() {
        await removeIsolatedClientDirectory(root);
      },
    };
  } catch (error) {
    try {
      await removeIsolatedClientDirectory(root);
    } catch (cleanupError) {
      const cleanupCode =
        cleanupError instanceof LabIntegrationGuardError
          ? cleanupError.code
          : "ISOLATED_PRISMA_CLEANUP_FAILED";
      const failure = new LabIntegrationGuardError(cleanupCode);
      failure.setupCode =
        error instanceof LabIntegrationGuardError
          ? error.code
          : "ISOLATED_PRISMA_CLIENT_SETUP_FAILED";
      throw failure;
    }
    if (error instanceof LabIntegrationGuardError) throw error;
    throw new LabIntegrationGuardError("ISOLATED_PRISMA_CLIENT_SETUP_FAILED");
  }
}

function isDirectExecution() {
  return (
    typeof process.argv[1] === "string" &&
    pathToFileURL(resolve(process.argv[1])).href === import.meta.url
  );
}

async function main() {
  let invocation;
  try {
    invocation = validateRunnerInvocation(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "LAB_INTEGRATION_BLOCKED:CONFIGURATION",
    );
    process.exitCode = 2;
    return;
  }

  const syntheticHistoryKey = process.env[LAB_HISTORY_KEY_ENV];
  if (typeof syntheticHistoryKey !== "string") {
    console.error("LAB_INTEGRATION_BLOCKED:SYNTHETIC_HISTORY_KEY_REQUIRED");
    process.exitCode = 2;
    return;
  }
  const syntheticHistoryKeyBytes = Buffer.from(syntheticHistoryKey, "base64");
  if (
    syntheticHistoryKeyBytes.byteLength < 32 ||
    syntheticHistoryKeyBytes.toString("base64") !== syntheticHistoryKey
  ) {
    console.error("LAB_INTEGRATION_BLOCKED:SYNTHETIC_HISTORY_KEY_INVALID");
    process.exitCode = 2;
    return;
  }

  let isolatedClient;
  try {
    assertNoOperationalDatabaseEnv(process.env);
    isolatedClient = await createIsolatedPrismaClient(process.env);
    assertNoOperationalDatabaseEnv(process.env);
  } catch (error) {
    console.error(
      error instanceof LabIntegrationGuardError
        ? error.message
        : "LAB_INTEGRATION_BLOCKED:ISOLATED_PRISMA_CLIENT_SETUP_FAILED",
    );
    process.exitCode = 2;
    return;
  }

  try {
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--test",
        "scripts/whatsapp/attendance-prisma-lab.integration.test.ts",
      ],
      {
        cwd: PROJECT_ROOT,
        env: createChildEnvironment(
          process.env,
          invocation.config,
          invocation.includeSessionDelete,
          isolatedClient.clientUrl,
          syntheticHistoryKey,
        ),
        stdio: "inherit",
      },
    );
    if (child.error) {
      console.error("LAB_INTEGRATION_BLOCKED:TEST_PROCESS_COULD_NOT_START");
      process.exitCode = 1;
    } else {
      process.exitCode = child.status ?? 1;
    }
  } finally {
    try {
      await isolatedClient.cleanup();
    } catch {
      console.error("LAB_INTEGRATION_BLOCKED:ISOLATED_PRISMA_CLEANUP_FAILED");
      if (process.exitCode === undefined || process.exitCode === 0) {
        process.exitCode = 1;
      }
    }
  }
}

if (isDirectExecution()) void main();
