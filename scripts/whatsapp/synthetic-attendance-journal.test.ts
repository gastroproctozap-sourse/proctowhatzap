import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  assertOperationalJournalPathIsPhysical,
  resolveControlledWhatsAppTestJournalRoot,
  createSyntheticAttendanceJournal,
  resolveSyntheticAttendanceJournalRoot,
} from "../../src/modules/whatsapp/ai/synthetic-attendance-journal";

test("operational journal paths cannot traverse a junction or symbolic link", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-journal-isolation-"));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const syntheticRoot = path.join(root, "synthetic");
  const operationalParent = path.join(root, "data");
  const operationalRoot = path.join(operationalParent, "whatsapp-ai");
  await fs.mkdir(syntheticRoot);
  await fs.mkdir(operationalParent);
  try {
    await fs.symlink(syntheticRoot, operationalRoot, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (process.platform === "win32" && ["EPERM", "EACCES", "UNKNOWN"].includes((error as NodeJS.ErrnoException).code || "")) {
      t.skip("The Windows runner does not permit creating a test junction.");
      return;
    }
    throw error;
  }
  await assert.rejects(
    assertOperationalJournalPathIsPhysical(operationalRoot),
    { message: "SYNTHETIC_JOURNAL_ROOT_UNSAFE" },
  );
});

test("TF-02 journal root is physically separate from TF-01B and the operational journal", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "whatzap-tf02-journal-root-"));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const localAppData = path.join(root, "local-app-data");
  const projectRoot = path.join(root, "project");
  const tf01bRoot = resolveSyntheticAttendanceJournalRoot(localAppData, projectRoot);
  const tf02Root = resolveControlledWhatsAppTestJournalRoot(localAppData, projectRoot);
  const operationalRoot = path.resolve(projectRoot, "data", "whatsapp-ai");

  assert.notEqual(tf02Root, tf01bRoot);
  assert.notEqual(tf02Root, operationalRoot);
  assert.ok(path.relative(localAppData, tf02Root).startsWith("WA-AKG"));
  assert.throws(
    () => resolveControlledWhatsAppTestJournalRoot(undefined, projectRoot),
    { message: "TF02_JOURNAL_ROOT_UNAVAILABLE" },
  );
});

test("synthetic journal verifies its Windows ACL before use", async t => {
  if (process.platform !== "win32") {
    t.skip("Windows ACL verification is platform-specific.");
    return;
  }

  const localAppDataBase = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (!localAppDataBase || !path.isAbsolute(localAppDataBase)) {
    t.skip("LOCALAPPDATA is required for the Windows journal path test.");
    return;
  }
  const localAppData = await fs.mkdtemp(path.join(localAppDataBase, "whatzap-synthetic-attendance-"));
  const environmentKeys = [
    "LOCALAPPDATA",
    "AUTH_SECRET",
    "WA_AKG_TEST_MODE",
    "WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION",
    "WA_AKG_ATTENDANCE_HISTORY_KEY_V1",
  ] as const;
  const previousEnvironment = new Map(
    environmentKeys.map(key => [key, process.env[key]]),
  );
  t.after(async () => {
    for (const key of environmentKeys) {
      const previous = previousEnvironment.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    await fs.rm(localAppData, { recursive: true, force: true });
  });

  process.env.LOCALAPPDATA = localAppData;
  process.env.AUTH_SECRET = "synthetic-journal-acl-test-secret";
  process.env.WA_AKG_TEST_MODE = "true";
  process.env.WA_AKG_ATTENDANCE_HISTORY_CURRENT_KEY_VERSION = "1";
  process.env.WA_AKG_ATTENDANCE_HISTORY_KEY_V1 = Buffer.alloc(32, 1).toString("base64");

  await assert.doesNotReject(createSyntheticAttendanceJournal);
});
