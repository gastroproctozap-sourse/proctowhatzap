import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createDashboardAttendanceLabWorkspace } from "./dashboard-attendance-lab-workspace.mjs";
import { planSyntheticFixture } from "./wa-akg-synthetic-seed.mjs";
import { createLabEnvironment } from "./run-dashboard-attendance-lab.mjs";

test("the bound workspace type-checks without a database or network", async (t) => {
  const project = process.cwd();
  const workspace = await createDashboardAttendanceLabWorkspace(project);
  t.after(() => workspace.cleanup());
  const clientRoot = await mkdtemp(path.join(await realpath(tmpdir()), "wa-akg-prisma-lab-"));
  t.after(() => rm(clientRoot, { recursive: true, force: true }));
  const client = path.join(clientRoot, "client");
  await mkdir(client);
  await writeFile(path.join(client, "index.js"),
    'const config = {"relativeEnvPaths":{"rootEnvPath":null,"schemaEnvPath":null}};\nmodule.exports = { PrismaClient: class {} };\n');
  await writeFile(path.join(client, "index.d.ts"), 'export { PrismaClient, Prisma, Role } from "@prisma/client";\n');
  await workspace.bindPrisma(pathToFileURL(path.join(client, "index.js")).href);
  const { plan } = await planSyntheticFixture();
  const labEnv = createLabEnvironment({}, "mysql://wa_akg_lab:synthetic@127.0.0.1:3306/wa_akg_homolog");
  await workspace.initializeJournal(plan, labEnv.AUTH_SECRET);
  await workspace.bindTransport(plan.runId);
  const serverEnv = await workspace.prepareServerEnvironment(labEnv, 3030);
  assert.equal(serverEnv.WA_AKG_BROWSER_TEST_MODE, undefined);
  for (const relativePath of [
    "src/lib/auth.ts", "src/app/dashboard/chat/actions.ts",
    "src/modules/whatsapp/ai/attendance-service.ts", "next.config.ts",
  ]) {
    assert.deepEqual(await readFile(path.join(workspace.root, relativePath)), await readFile(path.join(project, relativePath)));
  }
  const originalChat = await readFile(path.join(project, "src/modules/whatsapp/chat.service.ts"), "utf8");
  const isolatedChat = await readFile(path.join(workspace.root, "src/modules/whatsapp/chat.service.ts"), "utf8");
  assert.equal(isolatedChat, originalChat
    .replace('import { waManager } from "@/modules/whatsapp/manager";',
      'import { waManager } from "@/modules/whatsapp/wa-akg-lab-transport-runtime";')
    .replace('import { onMessageSent } from "@/lib/webhook";',
      'import { onMessageSent } from "@/modules/whatsapp/wa-akg-lab-transport-runtime";'));
  const env = {};
  for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "ComSpec", "PATHEXT"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const result = spawnSync(process.execPath, [
    "--import", pathToFileURL(path.join(project, "scripts", "test", "block-network.mjs")).href,
    path.join(project, "node_modules", "typescript", "bin", "tsc"),
    "--noEmit", "--incremental", "false",
  ], { cwd: workspace.root, env, encoding: "utf8", timeout: 120000 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
