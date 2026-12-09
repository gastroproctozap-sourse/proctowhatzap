import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import journalModule from "../../src/modules/whatsapp/ai/journal.ts";
import { validateSyntheticPlan } from "./wa-akg-synthetic-seed.mjs";

const { ResponseJournal } = journalModule;
const projectRoot = fileURLToPath(new URL("../..", import.meta.url));

function blocked(code) {
  throw Object.assign(new Error(`SYNTHETIC_JOURNAL_BLOCKED:${code}`), { code });
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== "" && relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function planSyntheticJournal(plan) {
  let snapshot;
  try {
    snapshot = structuredClone(plan);
  } catch {
    blocked("INVALID_PLAN");
  }
  validateSyntheticPlan(snapshot);
  return snapshot.conversations.map(({ sessionExternalId, jid, requestKeyId }) => ({
    sessionId: sessionExternalId,
    jid,
    messageId: requestKeyId,
    chatKey: JSON.stringify([sessionExternalId, jid]),
    receiptKey: JSON.stringify([sessionExternalId, jid, requestKeyId]),
    chat: { human: true, botIds: [] },
    receipt: { status: "human", decision: "human_request" },
  }));
}

async function writeSyntheticJournal(directory, secret, entries) {
  const journal = new ResponseJournal(directory, secret);
  for (const entry of entries) {
    await journal.write(entry.chatKey, entry.chat);
    await journal.write(entry.receiptKey, entry.receipt);
    await journal.addHumanReferral(entry.sessionId, entry.jid, entry.messageId);
  }
}

// The caller owns an exclusive, private, empty mkdtemp directory. This function
// creates one new run-specific child and never replaces or removes a journal.
export async function initializeSyntheticJournal({ plan, temporaryDirectory, secret }) {
  let snapshot;
  try {
    snapshot = structuredClone(plan);
  } catch {
    blocked("INVALID_PLAN");
  }
  validateSyntheticPlan(snapshot);
  const entries = planSyntheticJournal(snapshot);
  if (typeof temporaryDirectory !== "string" || !path.isAbsolute(temporaryDirectory) ||
      !path.basename(path.normalize(temporaryDirectory)).startsWith("waakg-seed-") ||
      typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    blocked("INVALID_ARGUMENTS");
  }

  try {
    const stat = await fs.lstat(temporaryDirectory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) blocked("UNSAFE_TEMP_DIRECTORY");
    const [root, systemTemp, project] = await Promise.all([
      fs.realpath(temporaryDirectory), fs.realpath(os.tmpdir()), fs.realpath(projectRoot),
    ]);
    if (!isWithin(systemTemp, root) || root === project || isWithin(project, root)) {
      blocked("UNSAFE_TEMP_DIRECTORY");
    }
    if ((await fs.readdir(root)).length !== 0) blocked("TEMP_DIRECTORY_NOT_EMPTY");
    const journalDirectory = path.join(root, `journal-${snapshot.runId}`);
    await fs.mkdir(journalDirectory, { mode: 0o700 });
    const resolvedJournal = await fs.realpath(journalDirectory);
    if (path.dirname(resolvedJournal) !== root) blocked("UNSAFE_TEMP_DIRECTORY");
    await writeSyntheticJournal(resolvedJournal, secret, entries);
    return { runId: snapshot.runId, journalDirectory: resolvedJournal };
  } catch (error) {
    if (typeof error?.code === "string" &&
        /^(UNSAFE_TEMP_DIRECTORY|TEMP_DIRECTORY_NOT_EMPTY)$/.test(error.code)) throw error;
    blocked("INITIALIZATION_FAILED");
  }
}

// For an owned, newly created lab workspace, use the exact path read by
// createResponseJournal(). This is not a network or process isolation boundary.
export async function initializeWorkspaceSyntheticJournal({ plan, workspaceDirectory, secret }) {
  let snapshot;
  try {
    snapshot = structuredClone(plan);
  } catch {
    blocked("INVALID_PLAN");
  }
  validateSyntheticPlan(snapshot);
  const entries = planSyntheticJournal(snapshot);
  if (typeof workspaceDirectory !== "string" || !path.isAbsolute(workspaceDirectory) ||
      !path.basename(path.normalize(workspaceDirectory)).startsWith("wa-akg-attendance-workspace-") ||
      typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    blocked("INVALID_ARGUMENTS");
  }
  try {
    const rootStat = await fs.lstat(workspaceDirectory);
    const dataPath = path.join(workspaceDirectory, "data");
    const dataStat = await fs.lstat(dataPath);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() ||
        !dataStat.isDirectory() || dataStat.isSymbolicLink()) blocked("UNSAFE_TEMP_DIRECTORY");
    const [root, data, systemTemp, project] = await Promise.all([
      fs.realpath(workspaceDirectory), fs.realpath(dataPath),
      fs.realpath(os.tmpdir()), fs.realpath(projectRoot),
    ]);
    if (!isWithin(systemTemp, root) || root === project || isWithin(project, root) ||
        data !== path.join(root, "data")) blocked("UNSAFE_TEMP_DIRECTORY");
    if ((await fs.readdir(data)).length !== 0) blocked("TEMP_DIRECTORY_NOT_EMPTY");
    const journalDirectory = path.join(data, "whatsapp-ai");
    await fs.mkdir(journalDirectory, { mode: 0o700 });
    const resolvedJournal = await fs.realpath(journalDirectory);
    if (path.dirname(resolvedJournal) !== data) blocked("UNSAFE_TEMP_DIRECTORY");
    await writeSyntheticJournal(resolvedJournal, secret, entries);
    return { runId: snapshot.runId, journalDirectory: resolvedJournal };
  } catch (error) {
    if (typeof error?.code === "string" &&
        /^(UNSAFE_TEMP_DIRECTORY|TEMP_DIRECTORY_NOT_EMPTY)$/.test(error.code)) throw error;
    blocked("INITIALIZATION_FAILED");
  }
}
