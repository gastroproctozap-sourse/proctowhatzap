import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ResponseJournal } from "./journal";
import { requireAttendanceHistoryProvider } from "./attendance-runtime-service";
import {
  isControlledTestMode,
  isControlledWhatsAppTestMode,
  controlledWhatsAppTestReadContactJid,
  TF02_TEST_SESSION_ID,
} from "@/lib/runtime-mode";

export const SYNTHETIC_ATTENDANCE_SESSION_ID = "demo-ai-procto-gastro";
export const SYNTHETIC_ATTENDANCE_SESSION_DB_ID = "cmwaqew0p0002vwfffuci2j8s";
export const SYNTHETIC_ATTENDANCE_JID = "tf01b-attendance@synthetic.invalid";
export const SYNTHETIC_ATTENDANCE_CONTACT_ID = "wa-akg-tf01b-contact-v1";
export const SYNTHETIC_ATTENDANCE_MESSAGE_ID = "wa-akg-tf01b-message-v1";
export const SYNTHETIC_ATTENDANCE_MESSAGE_KEY = "WA-AKG-TF01B-ATTENDANCE-V1";
export const SYNTHETIC_ATTENDANCE_MESSAGE_TEXT =
  "Quero falar com um atendente. (conversa sintética TF-01B)";
export const SYNTHETIC_ATTENDANCE_CONTACT_NAME = "TF-01B Atendimento Sintético";

function normalizePath(value: string) {
  return path.resolve(value).replace(/[\\/]+$/, "").toLowerCase();
}

function isWithin(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function resolveSyntheticAttendanceJournalRoot(
  localAppData = process.env.LOCALAPPDATA,
  projectRoot = process.cwd(),
) {
  if (!localAppData || !path.isAbsolute(localAppData)) {
    throw new Error("SYNTHETIC_JOURNAL_ROOT_UNAVAILABLE");
  }
  const root = path.resolve(
    localAppData,
    "WA-AKG",
    "synthetic-attendance",
    "tf01b",
    SYNTHETIC_ATTENDANCE_SESSION_ID,
  );
  const operationalRoot = path.resolve(projectRoot, "data", "whatsapp-ai");
  if (
    isWithin(operationalRoot, root) ||
    isWithin(root, operationalRoot) ||
    normalizePath(root) === normalizePath(operationalRoot)
  ) {
    throw new Error("SYNTHETIC_JOURNAL_ROOT_UNSAFE");
  }
  return root;
}

export function resolveControlledWhatsAppTestJournalRoot(
  localAppData = process.env.LOCALAPPDATA,
  projectRoot = process.cwd(),
) {
  if (!localAppData || !path.isAbsolute(localAppData)) {
    throw new Error("TF02_JOURNAL_ROOT_UNAVAILABLE");
  }
  const root = path.resolve(
    localAppData,
    "WA-AKG",
    "synthetic-attendance",
    "tf02",
    TF02_TEST_SESSION_ID,
  );
  const operationalRoot = path.resolve(projectRoot, "data", "whatsapp-ai");
  if (
    isWithin(operationalRoot, root) ||
    isWithin(root, operationalRoot) ||
    normalizePath(root) === normalizePath(operationalRoot)
  ) {
    throw new Error("TF02_JOURNAL_ROOT_UNSAFE");
  }
  return root;
}

export async function assertOperationalJournalPathIsPhysical(operationalRoot: string) {
  const resolvedRoot = path.resolve(operationalRoot);
  const parsed = path.parse(resolvedRoot);
  const parts = resolvedRoot.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stats = await fs.lstat(current);
      const canonical = await fs.realpath(current);
      if (
        stats.isSymbolicLink() ||
        !stats.isDirectory() ||
        normalizePath(canonical) !== normalizePath(current)
      ) {
        throw new Error("SYNTHETIC_JOURNAL_ROOT_UNSAFE");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      if (error instanceof Error && error.message === "SYNTHETIC_JOURNAL_ROOT_UNSAFE") {
        throw error;
      }
      throw new Error("SYNTHETIC_JOURNAL_ROOT_UNSAFE");
    }
  }
}

async function ensureDirectoryChain(root: string, allowCreation = true) {
  const parsed = path.parse(root);
  const parts = root.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  let rootCreated = false;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stats = await fs.lstat(current);
      const canonical = await fs.realpath(current);
      if (
        stats.isSymbolicLink() ||
        !stats.isDirectory() ||
        normalizePath(canonical) !== normalizePath(current)
      ) {
        throw new Error("SYNTHETIC_JOURNAL_PATH_UNSAFE");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!allowCreation) throw new Error("TF02_JOURNAL_ROOT_UNAVAILABLE");
      await fs.mkdir(current, { mode: 0o700 });
      if (normalizePath(current) === normalizePath(root)) rootCreated = true;
      const stats = await fs.lstat(current);
      const canonical = await fs.realpath(current);
      if (
        stats.isSymbolicLink() ||
        !stats.isDirectory() ||
        normalizePath(canonical) !== normalizePath(current)
      ) {
        throw new Error("SYNTHETIC_JOURNAL_PATH_UNSAFE");
      }
    }
  }
  return rootCreated;
}

function childProcessEnvironment() {
  return {
    NODE_ENV: process.env.NODE_ENV || "production",
    ...Object.fromEntries(
    ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA"]
      .flatMap(key => process.env[key] ? [[key, process.env[key] as string]] : []),
    ),
  };
}

function currentUserSid() {
  try {
    const output = execFileSync(
      "whoami.exe",
      ["/user", "/fo", "csv", "/nh"],
      { encoding: "utf8", windowsHide: true, env: childProcessEnvironment() },
    );
    const sid = output.match(/S-1-\d+(?:-\d+)+/i)?.[0];
    if (!sid) throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
    return sid;
  } catch {
    throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
  }
}

function inspectWindowsAcl(root: string) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$path = $env:WA_AKG_SYNTHETIC_JOURNAL_ACL_PATH",
    "if ([string]::IsNullOrWhiteSpace($path)) { throw 'SYNTHETIC_JOURNAL_ACL_UNVERIFIED' }",
    "$acl = Get-Acl -LiteralPath $path",
    "$rules = @($acl.Access | ForEach-Object {",
    "  $sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value",
    "  [pscustomobject]@{ Sid = $sid; Rights = $_.FileSystemRights.ToString(); Type = $_.AccessControlType.ToString(); Inherited = $_.IsInherited }",
    "})",
    "[pscustomobject]@{ Protected = $acl.AreAccessRulesProtected; Rules = $rules } | ConvertTo-Json -Compress -Depth 4",
  ].join("; ");
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...childProcessEnvironment(),
          WA_AKG_SYNTHETIC_JOURNAL_ACL_PATH: root,
        },
      },
    );
    const result = JSON.parse(output.trim()) as {
      Protected?: boolean;
      Rules?: Array<{ Sid?: string; Rights?: string; Type?: string; Inherited?: boolean }> |
        { Sid?: string; Rights?: string; Type?: string; Inherited?: boolean };
    };
    const rules = Array.isArray(result.Rules) ? result.Rules : result.Rules ? [result.Rules] : [];
    return { protected: result.Protected === true, rules };
  } catch {
    throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
  }
}

function verifyWindowsAcl(root: string, userSid: string) {
  const acl = inspectWindowsAcl(root);
  const allowedSids = new Set([userSid, "S-1-5-18", "S-1-5-32-544"]);
  if (
    !acl.protected ||
    acl.rules.length !== allowedSids.size ||
    acl.rules.some(rule =>
      !rule.Sid ||
      !allowedSids.has(rule.Sid) ||
      rule.Type !== "Allow" ||
      rule.Inherited ||
      !rule.Rights?.includes("FullControl")
    )
  ) {
    throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
  }
}

async function restrictWindowsAcl(root: string) {
  const userSid = currentUserSid();
  try {
    execFileSync(
      "icacls.exe",
      [
        root,
        "/inheritance:r",
        "/grant:r",
        `*${userSid}:(OI)(CI)F`,
        "*S-1-5-18:(OI)(CI)F",
        "*S-1-5-32-544:(OI)(CI)F",
      ],
      { encoding: "utf8", windowsHide: true, env: childProcessEnvironment() },
    );
  } catch {
    throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
  }
  verifyWindowsAcl(root, userSid);
}

async function verifyPrivateDirectory(root: string, allowCreation = true) {
  const rootCreated = await ensureDirectoryChain(root, allowCreation);
  if (process.platform === "win32") {
    const userSid = currentUserSid();
    if (rootCreated) await restrictWindowsAcl(root);
    else verifyWindowsAcl(root, userSid);
    return;
  }
  if (rootCreated) await fs.chmod(root, 0o700);
  const stats = await fs.stat(root);
  if ((stats.mode & 0o777) !== 0o700) {
    throw new Error("SYNTHETIC_JOURNAL_ACL_UNVERIFIED");
  }
}

export async function createSyntheticAttendanceJournal() {
  if (!isControlledTestMode()) {
    throw new Error("SYNTHETIC_JOURNAL_REQUIRES_CONTROLLED_MODE");
  }
  requireAttendanceHistoryProvider();
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("JOURNAL_SECRET_REQUIRED");
  await assertOperationalJournalPathIsPhysical(
    path.resolve(process.cwd(), "data", "whatsapp-ai"),
  );
  const root = resolveSyntheticAttendanceJournalRoot();
  await verifyPrivateDirectory(root);
  return new ResponseJournal(
    root,
    secret,
    { requireExistingSafeRoot: true },
  );
}

export async function createControlledWhatsAppTestJournal() {
  if (!isControlledWhatsAppTestMode()) {
    throw new Error("TF02_JOURNAL_REQUIRES_APPROVED_MODE");
  }

  requireAttendanceHistoryProvider();
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("JOURNAL_SECRET_REQUIRED");
  await assertOperationalJournalPathIsPhysical(
    path.resolve(process.cwd(), "data", "whatsapp-ai"),
  );
  const root = resolveControlledWhatsAppTestJournalRoot();
  await verifyPrivateDirectory(root);
  return new ResponseJournal(
    root,
    secret,
    { requireExistingSafeRoot: true },
  );
}

export async function createControlledWhatsAppTestReadJournal(sessionId: string) {
  if (!controlledWhatsAppTestReadContactJid(sessionId)) {
    throw new Error("TF02_JOURNAL_REQUIRES_APPROVED_MODE");
  }
  requireAttendanceHistoryProvider();
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("JOURNAL_SECRET_REQUIRED");
  await assertOperationalJournalPathIsPhysical(path.resolve(process.cwd(), "data", "whatsapp-ai"));
  const root = resolveControlledWhatsAppTestJournalRoot();
  await verifyPrivateDirectory(root, false);
  return new ResponseJournal(root, secret, { requireExistingSafeRoot: true });
}
