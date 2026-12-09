import { test } from "node:test";
import assert from "node:assert/strict";
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { createDashboardAttendanceLabWorkspace } from "./dashboard-attendance-lab-workspace.mjs";
import { planSyntheticFixture } from "./wa-akg-synthetic-seed.mjs";
import journalModule from "../../src/modules/whatsapp/ai/journal.ts";
import referralModule from "../../src/modules/whatsapp/ai/human-referral-queue.ts";
import { createLabEnvironment } from "./run-dashboard-attendance-lab.mjs";

async function put(root, name, content = "synthetic") {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
}

async function fixture(t) {
  const parent = await mkdtemp(path.join(tmpdir(), "attendance-fixture-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "app");
  await mkdir(root);
  for (const name of [
    "package.json", "next.config.ts", "tsconfig.json", "next-env.d.ts",
    "postcss.config.mjs", "middleware.ts", "scripts/next-server-bootstrap.mjs",
    "prisma/schema.prisma", "scripts/test/wa-akg-lab-prisma-guard.mjs",
    "scripts/test/wa-akg-synthetic-transport.ts", "scripts/test/wa-akg-lab-transport-runtime.ts",
    "scripts/whatsapp/attendance-prisma-lab-config.mjs",
  ]) await put(root, name);
  await mkdir(path.join(root, "node_modules"));
  await mkdir(path.join(root, "src"));
  await put(root, "src/lib/prisma.ts", 'throw new Error("operational client must not run");');
  await put(root, "src/lib/admin-user-operations.ts", 'import { Prisma, type Role } from "@prisma/client";');
  await put(root, "src/app/dashboard/autoreply/actions.ts", 'import { Prisma } from "@prisma/client";');
  await put(root, "src/app/api/autoreplies/[sessionId]/route.ts", 'import { Prisma } from "@prisma/client";');
  return { root, parent };
}

test("copies real allowlisted sources, isolates runtime files and cleans only its own root", async (t) => {
  const { root, parent } = await fixture(t);
  await put(root, "src/app/dashboard/chat/actions.ts", "real actions");
  await put(root, "src/auth.config.ts", "real auth");
  await put(root, "src/app/api/logs/route.ts", "real logs route");
  await put(root, "scripts/dashboard-browser/actions.ts", "existing fixture code");
  await put(root, "public/icon.svg", "<svg/>");
  await put(root, "public/media/user.png");
  await put(root, "src/.env.local", "synthetic secret");
  await put(root, "src/secrets.key", "synthetic secret");
  await put(root, ".env", "synthetic secret");
  await put(root, "data/session.json", "synthetic secret");
  await put(root, "logs/app.log", "synthetic secret");
  await put(parent, "keep.txt", "keep");

  const workspace = await createDashboardAttendanceLabWorkspace(root);
  t.after(() => workspace.cleanup());
  assert.notEqual(workspace.root, root);
  assert.equal(await readFile(path.join(workspace.root, "src/app/dashboard/chat/actions.ts"), "utf8"), "real actions");
  assert.equal(await readFile(path.join(workspace.root, "src/auth.config.ts"), "utf8"), "real auth");
  assert.equal(await readFile(path.join(workspace.root, "src/app/api/logs/route.ts"), "utf8"), "real logs route");
  const prismaSource = await readFile(path.join(workspace.root, "src/lib/prisma.ts"), "utf8");
  assert.equal(await readFile(path.join(root, "src/lib/prisma.ts"), "utf8"), 'throw new Error("operational client must not run");');
  const compiled = ts.transpileModule(prismaSource, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  assert.doesNotMatch(compiled, /require\s*\(/);
  assert.throws(() => runInNewContext(compiled, { exports: {} }), /VERIFIED_IN_PROCESS_PRISMA_REQUIRED/);
  assert.deepEqual(await readdir(path.join(workspace.root, "data")), []);
  assert.deepEqual(await readdir(path.join(workspace.root, "logs")), []);
  for (const name of [".env", "src/.env.local", "src/secrets.key", "public/media/user.png", "data/session.json"]) {
    await assert.rejects(lstat(path.join(workspace.root, name)), { code: "ENOENT" });
  }
  assert.equal((await lstat(path.join(workspace.root, "node_modules"))).isSymbolicLink(), true);
  assert.equal(await realpath(path.join(workspace.root, "node_modules")), await realpath(path.join(root, "node_modules")));
  await workspace.cleanup();
  await workspace.cleanup();
  await assert.rejects(lstat(workspace.root), { code: "ENOENT" });
  assert.equal(await readFile(path.join(parent, "keep.txt"), "utf8"), "keep");
  assert.equal(await readFile(path.join(root, "data/session.json"), "utf8"), "synthetic secret");
});

test("rejects a junction inside an allowlisted tree without following it", async (t) => {
  const { root, parent } = await fixture(t);
  const outside = path.join(parent, "outside");
  await mkdir(outside);
  await put(outside, "hidden.ts", "not copied");
  await symlink(outside, path.join(root, "src", "linked"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(createDashboardAttendanceLabWorkspace(root), {
    code: "SUSPICIOUS_LINK", message: /src[\\/]linked/,
  });
  assert.equal(await readFile(path.join(outside, "hidden.ts"), "utf8"), "not copied");
});

test("rejects hard-linked source files", async (t) => {
  const { root, parent } = await fixture(t);
  await put(parent, "outside.ts", "not copied");
  await link(path.join(parent, "outside.ts"), path.join(root, "src", "linked.ts"));
  await assert.rejects(createDashboardAttendanceLabWorkspace(root), { code: "SUSPICIOUS_HARDLINK" });
});

test("rejects a linked node_modules instead of trusting its target", async (t) => {
  const { root, parent } = await fixture(t);
  const modules = path.join(root, "node_modules");
  await rm(modules, { recursive: true });
  const outside = path.join(parent, "outside-modules");
  await mkdir(outside);
  await symlink(outside, modules, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(createDashboardAttendanceLabWorkspace(root), {
    code: "SUSPICIOUS_LINK", message: /node_modules/,
  });
});

test("requires the actual source tree", async (t) => {
  const { root } = await fixture(t);
  await rm(path.join(root, "src"), { recursive: true });
  await assert.rejects(createDashboardAttendanceLabWorkspace(root), { code: "ENOENT" });
});

test("initializes the owned workspace journal read by the application", async (t) => {
  const { root } = await fixture(t);
  const workspace = await createDashboardAttendanceLabWorkspace(root);
  t.after(() => workspace.cleanup());
  const { plan } = await planSyntheticFixture();
  const secret = "synthetic-only-secret-32-characters-minimum";
  const result = await workspace.initializeJournal(plan, secret);
  assert.equal(result.journalDirectory, path.join(workspace.root, "data", "whatsapp-ai"));
  const journal = new journalModule.ResponseJournal(result.journalDirectory, secret);
  for (const conversation of plan.conversations) {
    assert.equal(await referralModule.hasHumanReferral(
      journal, conversation.sessionExternalId, conversation.jid,
    ), true);
  }
  await assert.rejects(workspace.initializeJournal(plan, secret), { code: "TEMP_DIRECTORY_NOT_EMPTY" });
});

test("binds only an isolated no-env client in the owned workspace", async (t) => {
  const { root } = await fixture(t);
  const workspace = await createDashboardAttendanceLabWorkspace(root);
  t.after(() => workspace.cleanup());
  const clientRoot = await mkdtemp(path.join(await realpath(tmpdir()), "wa-akg-prisma-lab-"));
  t.after(() => rm(clientRoot, { recursive: true, force: true }));
  const index = path.join(clientRoot, "client", "index.js");
  await put(clientRoot, "client/index.js", '"relativeEnvPaths": { "rootEnvPath": null, "schemaEnvPath": null }');
  await assert.rejects(workspace.bindPrisma(pathToFileURL(path.join(root, "src", "lib", "prisma.ts")).href), {
    code: "INVALID_PRISMA_CLIENT",
  });
  await workspace.bindPrisma(pathToFileURL(index).href);
  const source = await readFile(path.join(workspace.root, "src", "lib", "prisma.ts"), "utf8");
  assert.match(source, /lab-prisma-client\/index\.js/);
  assert.match(source, /createVerifiedLabPrisma/);
  assert.match(await readFile(path.join(workspace.root, "src/lib/admin-user-operations.ts"), "utf8"), /lab-prisma-namespace/);
  assert.match(await readFile(path.join(root, "src/lib/admin-user-operations.ts"), "utf8"), /@prisma\/client/);
  assert.equal(await realpath(path.join(workspace.root, "lab-prisma-client")), path.dirname(index));
  assert.equal(await readFile(path.join(root, "src", "lib", "prisma.ts"), "utf8"), 'throw new Error("operational client must not run");');
  await assert.rejects(workspace.bindPrisma(pathToFileURL(index).href), { code: "PRISMA_ALREADY_BOUND" });
});

test("binds fake transport only after matching Prisma and journal setup", async (t) => {
  const { root } = await fixture(t);
  const chat = 'import { waManager } from "@/modules/whatsapp/manager";\nimport { onMessageSent } from "@/lib/webhook";\n';
  await put(root, "src/modules/whatsapp/chat.service.ts", chat);
  const workspace = await createDashboardAttendanceLabWorkspace(root);
  t.after(() => workspace.cleanup());
  const { plan } = await planSyntheticFixture();
  const env = createLabEnvironment({}, "mysql://wa_akg_lab:synthetic@127.0.0.1:3306/wa_akg_homolog");
  await assert.rejects(workspace.prepareServerEnvironment(env, 3030), { code: "SERVER_PREREQUISITES_REQUIRED" });
  await assert.rejects(workspace.bindTransport(plan.runId), { code: "TRANSPORT_PREREQUISITES_REQUIRED" });
  const clientRoot = await mkdtemp(path.join(await realpath(tmpdir()), "wa-akg-prisma-lab-"));
  t.after(() => rm(clientRoot, { recursive: true, force: true }));
  await put(clientRoot, "client/index.js", '"relativeEnvPaths": { "rootEnvPath": null, "schemaEnvPath": null }');
  await workspace.bindPrisma(pathToFileURL(path.join(clientRoot, "client", "index.js")).href);
  await workspace.initializeJournal(plan, env.AUTH_SECRET);
  await assert.rejects(workspace.bindTransport("other"), { code: "TRANSPORT_PREREQUISITES_REQUIRED" });
  await workspace.bindTransport(plan.runId);
  const bound = await readFile(path.join(workspace.root, "src/modules/whatsapp/chat.service.ts"), "utf8");
  assert.equal((bound.match(/wa-akg-lab-transport-runtime/g) ?? []).length, 2);
  assert.equal(await readFile(path.join(root, "src/modules/whatsapp/chat.service.ts"), "utf8"), chat);
  await assert.rejects(workspace.bindTransport(plan.runId), { code: "TRANSPORT_ALREADY_BOUND" });
  const serverEnv = await workspace.prepareServerEnvironment(env, 3030);
  assert.equal(serverEnv.AUTH_SECRET, env.AUTH_SECRET);
  assert.equal(serverEnv.WA_AKG_LAB_RUN_ID, plan.runId);
  assert.equal(serverEnv.WA_AKG_TEST_MODE, "true");
  assert.equal(serverEnv.HOSTNAME, "127.0.0.1");
  assert.equal(serverEnv.PORT, "3030");
  assert.equal(serverEnv.WA_AKG_BROWSER_TEST_MODE, undefined);
  await assert.rejects(workspace.prepareServerEnvironment({ ...env, AUTH_SECRET: "different" }, 3030), { code: "SERVER_SECRET_MISMATCH" });
  await assert.rejects(workspace.prepareServerEnvironment(env, 3306), { code: "INVALID_SERVER_PORT" });
});

test("refuses cleanup when the generated directory has been replaced", async (t) => {
  const { root } = await fixture(t);
  const workspace = await createDashboardAttendanceLabWorkspace(root);
  const original = `${workspace.root}-saved`;
  await rename(workspace.root, original);
  await mkdir(workspace.root);
  await put(workspace.root, "keep.txt", "keep");
  try {
    await assert.rejects(workspace.cleanup(), { code: "WORKSPACE_REPLACED" });
    await assert.rejects(workspace.initializeJournal({}, "synthetic-only-secret-32-characters-minimum"), {
      code: "WORKSPACE_REPLACED",
    });
    assert.equal(await readFile(path.join(workspace.root, "keep.txt"), "utf8"), "keep");
  } finally {
    await rm(workspace.root, { recursive: true, force: true });
    await rename(original, workspace.root);
    await workspace.cleanup();
  }
});
