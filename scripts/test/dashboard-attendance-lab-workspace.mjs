import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLabConfig } from "../whatsapp/attendance-prisma-lab-config.mjs";

// Only application inputs are copied. In particular public/media is runtime data,
// not a static asset. No .env file, database, log, or credential file is included.
const ROOT_FILES = [
  "package.json", "next.config.ts", "tsconfig.json", "next-env.d.ts",
  "postcss.config.mjs", "middleware.ts", "scripts/next-server-bootstrap.mjs",
  "prisma/schema.prisma", "scripts/test/wa-akg-lab-prisma-guard.mjs",
  "scripts/test/wa-akg-synthetic-transport.ts", "scripts/test/wa-akg-lab-transport-runtime.ts",
  "scripts/whatsapp/attendance-prisma-lab-config.mjs",
];
const TREES = [
  ["src", new Set([".ts", ".tsx", ".js", ".jsx", ".css", ".svg"])],
  ["public", new Set([".svg", ".png", ".jpg", ".jpeg", ".webp", ".ico", ".woff", ".woff2"])],
  ["scripts/dashboard-browser", new Set([".ts", ".tsx", ".js", ".mjs"])],
];
const EXCLUDED_DIRS = new Set(["node_modules", ".git", ".next"]);
const SENSITIVE_NAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|crt|cer|db|sqlite|sqlite3|log)|(?:credentials?|secrets?)(?:\..*)?)$/i;
// Deliberately no runtime import or fallback client. A validated in-process
// handoff is not yet available; this workspace must remain unusable for Prisma.
const BLOCKED_PRISMA_MODULE = `export const prisma: import("@prisma/client").PrismaClient = (() => {
  throw new Error("LAB_WORKSPACE_BLOCKED:VERIFIED_IN_PROCESS_PRISMA_REQUIRED");
})();
`;
const LAB_PRISMA_MODULE = `import { PrismaClient as LabPrismaClient } from "../../lab-prisma-client/index.js";
import { createVerifiedLabPrisma } from "../../scripts/test/wa-akg-lab-prisma-guard.mjs";
export const prisma: import("@prisma/client").PrismaClient = createVerifiedLabPrisma(LabPrismaClient, process.env);
`;
const LAB_PRISMA_NAMESPACE = `export { Prisma } from "../../lab-prisma-client/index.js";
export type { Role } from "../../lab-prisma-client/index.js";
`;
const PRISMA_NAMESPACE_USERS = [
  "src/lib/admin-user-operations.ts",
  "src/app/dashboard/autoreply/actions.ts",
  "src/app/api/autoreplies/[sessionId]/route.ts",
];

function failure(code, relativePath) {
  const error = new Error(`${code}: ${relativePath}`);
  error.code = code;
  return error;
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

async function checkedStat(filename, relativePath) {
  const stat = await lstat(filename);
  if (stat.isSymbolicLink()) throw failure("SUSPICIOUS_LINK", relativePath);
  if (!stat.isFile() && !stat.isDirectory()) throw failure("UNSUPPORTED_ENTRY", relativePath);
  if (stat.isFile() && stat.nlink > 1) throw failure("SUSPICIOUS_HARDLINK", relativePath);
  return stat;
}

async function copyRegular(source, destination, relativePath, expected) {
  // Verify the opened file is the same regular file we inspected. O_NOFOLLOW is
  // available on POSIX; on Windows lstat/fstat checks still detect ordinary links.
  const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat();
    if (!actual.isFile() || actual.nlink > 1 || actual.dev !== expected.dev || actual.ino !== expected.ino) {
      throw failure("SOURCE_CHANGED", relativePath);
    }
    await mkdir(path.dirname(destination), { recursive: true });
    const output = await open(destination, "wx", 0o600);
    try {
      // Copy from the verified descriptor, not by reopening the source path.
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        let offset = 0;
        while (offset < chunk.length) {
          const { bytesWritten } = await output.write(chunk, offset, chunk.length - offset);
          if (!bytesWritten) throw failure("COPY_FAILED", relativePath);
          offset += bytesWritten;
        }
      }
    } finally {
      await output.close();
    }
  } finally {
    await handle.close();
  }
}

async function copyTree(sourceRoot, targetRoot, relativePath, extensions, required = false) {
  const source = path.join(sourceRoot, relativePath);
  let stat;
  try {
    stat = await checkedStat(source, relativePath);
  } catch (error) {
    if (error.code === "ENOENT" && !required) return;
    throw error;
  }
  if (!stat.isDirectory()) throw failure("EXPECTED_DIRECTORY", relativePath);
  for (const name of await readdir(source)) {
    if (EXCLUDED_DIRS.has(name.toLowerCase()) || SENSITIVE_NAME.test(name) ||
        (relativePath === "public" && name.toLowerCase() === "media")) continue;
    const child = path.join(relativePath, name);
    const entry = await checkedStat(path.join(sourceRoot, child), child);
    if (entry.isDirectory()) {
      await copyTree(sourceRoot, targetRoot, child, extensions);
    } else if (extensions.has(path.extname(name).toLowerCase())) {
      await copyRegular(path.join(sourceRoot, child), path.join(targetRoot, child), child, entry);
    }
  }
}

/**
 * Create an offline workspace. The caller must not run it with operational
 * environment variables or browser-fixture flags. This is not a security sandbox.
 * Returns { root, cleanup() }; cleanup accepts no caller-supplied path.
 */
export async function createDashboardAttendanceLabWorkspace(sourceDirectory) {
  const sourceStat = await checkedStat(sourceDirectory, ".");
  if (!sourceStat.isDirectory()) throw failure("EXPECTED_DIRECTORY", ".");
  const sourceRoot = await realpath(sourceDirectory);
  const modulesPath = path.join(sourceRoot, "node_modules");
  const modulesStat = await checkedStat(modulesPath, "node_modules");
  if (!modulesStat.isDirectory()) throw failure("EXPECTED_DIRECTORY", "node_modules");
  const modulesRoot = await realpath(modulesPath);
  if (!inside(sourceRoot, modulesRoot)) throw failure("SUSPICIOUS_LINK", "node_modules");

  const tempRoot = await realpath(tmpdir());
  if (inside(sourceRoot, tempRoot)) throw failure("UNSAFE_TEMP_ROOT", ".");
  const root = await mkdtemp(path.join(tempRoot, "wa-akg-attendance-workspace-"));
  const identity = await lstat(root);
  let cleaned = false;
  let journalRunId;
  let journalSecret;
  async function assertWorkspaceIdentity() {
    if (cleaned) throw failure("WORKSPACE_REMOVED", ".");
    let current;
    try {
      current = await lstat(root);
    } catch (error) {
      if (error.code === "ENOENT") throw failure("WORKSPACE_REMOVED", ".");
      throw error;
    }
    if (current.isSymbolicLink() || !current.isDirectory() ||
        current.dev !== identity.dev || current.ino !== identity.ino ||
        path.dirname(await realpath(root)) !== tempRoot) {
      throw failure("WORKSPACE_REPLACED", ".");
    }
  }
  async function cleanup() {
    if (cleaned) return;
    try {
      await assertWorkspaceIdentity();
    } catch (error) {
      if (error.code === "WORKSPACE_REMOVED") { cleaned = true; return; }
      throw error;
    }
    await rm(root, { recursive: true, force: true });
    cleaned = true;
  }
  async function initializeJournal(plan, secret) {
    await assertWorkspaceIdentity();
    const { initializeWorkspaceSyntheticJournal } = await import("./wa-akg-synthetic-journal.mjs");
    const result = await initializeWorkspaceSyntheticJournal({ plan, workspaceDirectory: root, secret });
    journalRunId = result.runId;
    journalSecret = secret;
    return result;
  }
  let prismaBound = false;
  async function bindPrisma(clientUrl) {
    await assertWorkspaceIdentity();
    if (prismaBound) throw failure("PRISMA_ALREADY_BOUND", ".");
    let clientIndex;
    try { clientIndex = fileURLToPath(clientUrl); } catch { throw failure("INVALID_PRISMA_CLIENT", "."); }
    const clientDirectory = path.dirname(clientIndex);
    const clientRoot = path.dirname(clientDirectory);
    if (path.basename(clientIndex) !== "index.js" ||
        path.basename(clientDirectory) !== "client" ||
        !path.basename(clientRoot).startsWith("wa-akg-prisma-lab-") ||
        path.dirname(clientRoot) !== tempRoot) throw failure("INVALID_PRISMA_CLIENT", ".");
    for (const candidate of [clientRoot, clientDirectory, clientIndex]) {
      await checkedStat(candidate, "isolated-prisma-client");
      if (await realpath(candidate) !== candidate) throw failure("INVALID_PRISMA_CLIENT", ".");
    }
    const generated = await readFile(clientIndex, "utf8");
    const paths = generated.match(/"relativeEnvPaths"\s*:\s*\{([^}]*)\}/);
    const rootEnv = paths?.[1].match(/"rootEnvPath"\s*:\s*(null|"[^"]*")/);
    const schemaEnv = paths?.[1].match(/"schemaEnvPath"\s*:\s*(null|"[^"]*")/);
    if (!rootEnv || rootEnv[1] !== "null" || (schemaEnv && schemaEnv[1] !== "null")) {
      throw failure("INVALID_PRISMA_CLIENT", ".");
    }
    const namespaceSources = [];
    for (const relativePath of PRISMA_NAMESPACE_USERS) {
      const source = await readFile(path.join(root, relativePath), "utf8");
      const original = 'from "@prisma/client"';
      if (source.split(original).length !== 2) throw failure("PRISMA_IMPORTS_UNEXPECTED", relativePath);
      namespaceSources.push([relativePath, source.replace(original, 'from "@/lib/lab-prisma-namespace"')]);
    }
    await assertWorkspaceIdentity();
    const linkPath = path.join(root, "lab-prisma-client");
    await symlink(clientDirectory, linkPath, process.platform === "win32" ? "junction" : "dir");
    try {
      await writeFile(path.join(root, "src", "lib", "lab-prisma-namespace.ts"), LAB_PRISMA_NAMESPACE, { flag: "wx" });
      for (const [relativePath, source] of namespaceSources) {
        await writeFile(path.join(root, relativePath), source);
      }
      await writeFile(path.join(root, "src", "lib", "prisma.ts"), LAB_PRISMA_MODULE, "utf8");
      prismaBound = true;
    } catch (error) {
      await rm(linkPath);
      throw error;
    }
  }
  let transportBound = false;
  async function bindTransport(runId) {
    await assertWorkspaceIdentity();
    if (!prismaBound || !journalRunId || runId !== journalRunId) throw failure("TRANSPORT_PREREQUISITES_REQUIRED", ".");
    if (transportBound) throw failure("TRANSPORT_ALREADY_BOUND", ".");
    const chatPath = path.join(root, "src", "modules", "whatsapp", "chat.service.ts");
    const source = await readFile(chatPath, "utf8");
    const managerImport = 'import { waManager } from "@/modules/whatsapp/manager";';
    const webhookImport = 'import { onMessageSent } from "@/lib/webhook";';
    if (source.split(managerImport).length !== 2 || source.split(webhookImport).length !== 2) {
      throw failure("CHAT_SERVICE_IMPORTS_UNEXPECTED", ".");
    }
    const targetDirectory = path.dirname(chatPath);
    for (const name of ["wa-akg-synthetic-transport.ts", "wa-akg-lab-transport-runtime.ts"]) {
      await writeFile(path.join(targetDirectory, name), await readFile(path.join(root, "scripts", "test", name)), { flag: "wx" });
    }
    await assertWorkspaceIdentity();
    await writeFile(chatPath, source
      .replace(managerImport, 'import { waManager } from "@/modules/whatsapp/wa-akg-lab-transport-runtime";')
      .replace(webhookImport, 'import { onMessageSent } from "@/modules/whatsapp/wa-akg-lab-transport-runtime";'));
    transportBound = true;
  }
  async function prepareServerEnvironment(env, port) {
    await assertWorkspaceIdentity();
    if (!prismaBound || !transportBound || !journalRunId) throw failure("SERVER_PREREQUISITES_REQUIRED", ".");
    resolveLabConfig(env, { requireRunner: true });
    if (env.AUTH_SECRET !== journalSecret ||
        env.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION !== "1" ||
        typeof env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1 !== "string" ||
        Buffer.from(env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1, "base64").length < 32 ||
        Buffer.from(env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1, "base64").toString("base64") !== env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1) {
      throw failure("SERVER_SECRET_MISMATCH", ".");
    }
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3306) {
      throw failure("INVALID_SERVER_PORT", ".");
    }
    const child = {};
    for (const key of [
      "PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT",
      "WA_AKG_LAB_DATABASE_URL", "WA_AKG_LAB_RUNNER", "WA_AKG_ALLOW_LAB_INTEGRATION_TESTS",
      "WA_AKG_LAB_CONFIRM_TARGET", "AUTH_SECRET", "WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION",
      "WA_AKG_ATTENDANCE_HISTORY_KEY_V1",
    ]) {
      if (env[key] !== undefined) child[key] = env[key];
    }
    child.NODE_ENV = "development";
    child.WA_AKG_TEST_MODE = "true";
    child.WA_AKG_LAB_RUN_ID = journalRunId;
    child.HOSTNAME = "127.0.0.1";
    child.PORT = String(port);
    return child;
  }
  try {
    for (const relativePath of ROOT_FILES) {
      const source = path.join(sourceRoot, relativePath);
      // Check each parent too: a junction in an allowlisted path must not be followed.
      const parts = relativePath.split("/");
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join("/");
        const stat = await checkedStat(path.join(sourceRoot, parent), parent);
        if (!stat.isDirectory()) throw failure("EXPECTED_DIRECTORY", parent);
      }
      const stat = await checkedStat(source, relativePath);
      if (!stat.isFile()) throw failure("EXPECTED_FILE", relativePath);
      await copyRegular(source, path.join(root, relativePath), relativePath, stat);
    }
    for (const [directory, extensions] of TREES) {
      // scripts itself was checked above; other tree roots have no parent.
      await copyTree(sourceRoot, root, directory, extensions, directory === "src");
    }
    const prismaPath = path.join(root, "src", "lib", "prisma.ts");
    const prismaStat = await checkedStat(prismaPath, "src/lib/prisma.ts");
    if (!prismaStat.isFile()) throw failure("EXPECTED_FILE", "src/lib/prisma.ts");
    await writeFile(prismaPath, BLOCKED_PRISMA_MODULE, { encoding: "utf8", flag: "w" });
    await mkdir(path.join(root, "data"));
    await mkdir(path.join(root, "logs"));
    await symlink(modulesRoot, path.join(root, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    return { root, cleanup, initializeJournal, bindPrisma, bindTransport, prepareServerEnvironment };
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "WORKSPACE_CREATION_AND_CLEANUP_FAILED");
    }
    throw error;
  }
}
