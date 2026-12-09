import { createHash } from "node:crypto";
import type { ResponseJournal } from "./journal";

export type AttendanceIntroStatus = "pending" | "sent" | "unknown";

export type AttendanceIntroRecord = {
  status: AttendanceIntroStatus;
  assignedUserId: string;
  attendanceVersion: number;
  createdAt: string;
  sentAt?: string;
};

export type AttendanceIntroRecoveryStatus =
  | "in_progress"
  | "sent"
  | "unknown"
  | "aborted";

export type AttendanceIntroRecovery = {
  status: AttendanceIntroRecoveryStatus;
  attendanceVersion: number;
  attemptedBy: string;
  justification: string;
  idempotencyKey: string;
  attemptedAt: string;
  resolvedAt?: string;
};

function introKey(sessionId: string, jid: string) {
  return JSON.stringify(["attendance-intro", sessionId, jid]);
}

function recoveryKey(sessionId: string, jid: string, attendanceVersion: number) {
  return JSON.stringify(["attendance-intro-recovery", sessionId, jid, attendanceVersion]);
}

// Idempotency identity is scoped to a single human attendance: every assume,
// release+assume or transfer produces a new attendanceVersion, hence a new key.
// Receipts written under older keys remain untouched for audit.
export function attendanceIntroIdempotencyKey(
  sessionId: string,
  jid: string,
  attendanceVersion: number,
) {
  const digest = createHash("sha256")
    .update(`attendance-intro:${sessionId}:${jid}:${attendanceVersion}`)
    .digest("hex");
  return `intro-${digest}`;
}

export function attendanceIntroRetryIdempotencyKey(
  sessionId: string,
  jid: string,
  attendanceVersion: number,
) {
  return `${attendanceIntroIdempotencyKey(sessionId, jid, attendanceVersion)}-r1`;
}

export function sanitizeAttendanceDisplayName(value: string | null | undefined) {
  const cleaned = (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
}

export function attendanceIntroDisplayName(user: {
  name?: string | null;
  email?: string | null;
}) {
  const name = sanitizeAttendanceDisplayName(user.name);
  if (name) return name;
  const localPart = sanitizeAttendanceDisplayName(user.email?.split("@")[0]);
  return localPart;
}

export function attendanceIntroText(displayName: string | null) {
  return displayName
    ? `Olá! Sou ${displayName}, da recepção da Proctogastro. Vou continuar seu atendimento. Como posso ajudar?`
    : "Olá! Sou da recepção da Proctogastro. Vou continuar seu atendimento. Como posso ajudar?";
}

function isValidRecord(value: unknown): value is AttendanceIntroRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as AttendanceIntroRecord;
  return (
    (record.status === "pending" || record.status === "sent" || record.status === "unknown") &&
    typeof record.assignedUserId === "string" &&
    record.assignedUserId.length > 0 &&
    Number.isSafeInteger(record.attendanceVersion) &&
    record.attendanceVersion >= 0 &&
    typeof record.createdAt === "string"
  );
}

export async function readAttendanceIntro(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<AttendanceIntroRecord | null> {
  const record = await journal.read<unknown>(introKey(sessionId, jid));
  return isValidRecord(record) ? record : null;
}

export async function recordAttendanceIntro(
  journal: ResponseJournal,
  input: {
    sessionId: string;
    jid: string;
    assignedUserId: string;
    attendanceVersion: number;
  },
): Promise<void> {
  const key = introKey(input.sessionId, input.jid);
  await journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (isValidRecord(existing)) {
      if (
        existing.assignedUserId === input.assignedUserId &&
        existing.attendanceVersion === input.attendanceVersion
      ) {
        return;
      }
    }
    await journal.write(key, {
      status: "pending",
      assignedUserId: input.assignedUserId,
      attendanceVersion: input.attendanceVersion,
      createdAt: new Date().toISOString(),
    } satisfies AttendanceIntroRecord);
  });
}

export async function markAttendanceIntroSent(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<void> {
  const key = introKey(sessionId, jid);
  await journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (!isValidRecord(existing) || existing.status !== "pending") return;
    await journal.write(key, {
      ...existing,
      status: "sent",
      sentAt: new Date().toISOString(),
    } satisfies AttendanceIntroRecord);
  });
}

export async function markAttendanceIntroUnknown(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<void> {
  const key = introKey(sessionId, jid);
  await journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (!isValidRecord(existing) || existing.status !== "pending") return;
    await journal.write(key, {
      ...existing,
      status: "unknown",
    } satisfies AttendanceIntroRecord);
  });
}

function isValidRecovery(value: unknown): value is AttendanceIntroRecovery {
  if (!value || typeof value !== "object") return false;
  const recovery = value as AttendanceIntroRecovery;
  return (
    (recovery.status === "in_progress" ||
      recovery.status === "sent" ||
      recovery.status === "unknown" ||
      recovery.status === "aborted") &&
    typeof recovery.attendanceVersion === "number" &&
    Number.isSafeInteger(recovery.attendanceVersion) &&
    typeof recovery.attemptedBy === "string" &&
    recovery.attemptedBy.length > 0 &&
    typeof recovery.justification === "string" &&
    typeof recovery.idempotencyKey === "string" &&
    typeof recovery.attemptedAt === "string"
  );
}

export async function readAttendanceIntroRecovery(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
  attendanceVersion: number,
): Promise<AttendanceIntroRecovery | null> {
  const record = await journal.read<unknown>(recoveryKey(sessionId, jid, attendanceVersion));
  return isValidRecovery(record) ? record : null;
}

// Claims the single controlled recovery slot for an "unknown" intro of a
// specific attendance version. "aborted" means the attempt never reached the
// transport, so the slot may be claimed again; every other status blocks
// further retries for that attendance only.
export async function claimAttendanceIntroRecovery(
  journal: ResponseJournal,
  input: {
    sessionId: string;
    jid: string;
    attendanceVersion: number;
    attemptedBy: string;
    justification: string;
    idempotencyKey: string;
  },
): Promise<{ claimed: boolean; recovery: AttendanceIntroRecovery | null }> {
  const key = recoveryKey(input.sessionId, input.jid, input.attendanceVersion);
  return journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (isValidRecovery(existing) && existing.status !== "aborted") {
      return { claimed: false, recovery: existing };
    }
    const recovery: AttendanceIntroRecovery = {
      status: "in_progress",
      attendanceVersion: input.attendanceVersion,
      attemptedBy: input.attemptedBy,
      justification: input.justification,
      idempotencyKey: input.idempotencyKey,
      attemptedAt: new Date().toISOString(),
    };
    await journal.write(key, recovery);
    return { claimed: true, recovery };
  });
}

export async function resolveAttendanceIntroRecovery(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
  attendanceVersion: number,
  status: "sent" | "unknown" | "aborted",
): Promise<void> {
  const key = recoveryKey(sessionId, jid, attendanceVersion);
  await journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (!isValidRecovery(existing) || existing.status !== "in_progress") return;
    await journal.write(key, {
      ...existing,
      status,
      resolvedAt: new Date().toISOString(),
    } satisfies AttendanceIntroRecovery);
  });
}

// Retry success path: the intro was "unknown"; a confirmed retry send
// upgrades it to "sent". Never touches "pending" or "sent" records.
export async function markAttendanceIntroRetrySent(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<void> {
  const key = introKey(sessionId, jid);
  await journal.locked(key, async () => {
    const existing = await journal.read<unknown>(key);
    if (!isValidRecord(existing) || existing.status !== "unknown") return;
    await journal.write(key, {
      ...existing,
      status: "sent",
      sentAt: new Date().toISOString(),
    } satisfies AttendanceIntroRecord);
  });
}
