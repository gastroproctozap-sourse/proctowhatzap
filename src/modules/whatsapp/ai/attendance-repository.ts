import type {
  AttendanceCommandReceipt,
  AttendanceEventHistorySnapshot,
  AttendanceSnapshot,
  HistoricalAttendanceEvent,
} from "./attendance-domain";

export type TrustedAttendancePrincipal = {
  actorId: string;
  authMethod: "session" | "apiKey";
};

export type AttendanceUserRecord = {
  id: string;
  role: "SUPERADMIN" | "OWNER" | "STAFF";
};

export type AttendanceSessionRecord = {
  id: string;
  externalId: string;
  ownerId: string;
  status: string;
};

export type SessionAccessRecord = {
  sessionId: string;
  userId: string;
  canHandle: boolean;
};

export type AttendanceRecord = {
  id: string;
  sessionId: string;
  remoteJid: string;
  jidHash: string;
  state: AttendanceSnapshot["state"];
  assignedUserId: string | null;
  version: bigint;
};

export type StoredAttendanceEvent = {
  attendanceId: string;
  event: HistoricalAttendanceEvent;
};

export type DispatchSource =
  | "AI"
  | "COMMAND"
  | "AUTO_REPLY"
  | "WELCOME"
  | "SCHEDULED";

export type DispatchStatus =
  | "CLAIMED"
  | "IN_FLIGHT"
  | "SENT"
  | "FAILED"
  | "UNKNOWN"
  | "REVIEW_REQUIRED";

export type AutomatedDispatchRecord = {
  dispatchId: string;
  attendanceId: string;
  sessionId: string;
  source: DispatchSource;
  scheduleId: string | null;
  expectedVersion: number;
  idempotencyKey: string;
  commandSignature: string;
  status: DispatchStatus;
  createdAt: string;
  updatedAt: string;
};

export type DispatchEventKind =
  | "CLAIMED"
  | "IN_FLIGHT"
  | "SENT"
  | "FAILED"
  | "UNKNOWN"
  | "REVIEWED";

export type AutomatedDispatchEvent = {
  eventId: string;
  attendanceId: string;
  dispatchId: string;
  source: DispatchSource;
  kind: DispatchEventKind;
  attendanceVersion: number;
  idempotencyKey: string;
  commandSignature: string;
  occurredAt: string;
};

export type ScheduledOccurrenceKind = "ONCE" | "RECURRING";

export type ScheduledOccurrenceDecision =
  | "ELIGIBLE"
  | "SUSPENDED_HUMAN"
  | "REQUIRES_RESUME"
  | "SKIP_BACKLOG"
  | "UNKNOWN_REVIEW"
  | "DISCARDED";

export type ScheduledDispatchRecord = {
  scheduleId: string;
  attendanceId: string;
  sessionId: string;
  jidHash: string;
  kind: ScheduledOccurrenceKind;
  status: ScheduledOccurrenceDecision;
  occurrenceId: string;
  dueAt: string;
  nextOccurrenceAt: string | null;
  manualSendApproved: boolean;
  commandSignature: string;
  updatedAt: string;
};

export type AttendanceHistoryKey = {
  key: Uint8Array;
  keyVersion: number;
};

export type NewAttendanceEvent = {
  attendanceId: string;
  event: HistoricalAttendanceEvent;
};

export interface AttendanceTransaction {
  lockUsers(userIds: readonly string[]): Promise<AttendanceUserRecord[]>;
  lockSessionByExternalId(
    externalId: string,
  ): Promise<AttendanceSessionRecord | null>;
  lockSessionByInternalId(
    internalId: string,
  ): Promise<AttendanceSessionRecord | null>;
  lockSessionAccess(
    sessionId: string,
    userId: string,
  ): Promise<SessionAccessRecord | null>;
  updateSessionAccessCanHandle(
    sessionId: string,
    userId: string,
    canHandle: boolean,
  ): Promise<void>;
  deleteSessionAccess(sessionId: string, userId: string): Promise<void>;
  getOrCreateAttendance(input: {
    sessionId: string;
    remoteJid: string;
    jidHash: string;
  }): Promise<AttendanceRecord>;
  findAttendanceByConversation?(input: {
    sessionId: string;
    remoteJid: string;
    jidHash: string;
  }): Promise<AttendanceRecord | null>;
  findAttendanceById(id: string): Promise<AttendanceRecord | null>;
  listAttendances(sessionId: string): Promise<AttendanceRecord[]>;
  listAssignedAttendances(
    userId: string,
    sessionId?: string,
  ): Promise<AttendanceRecord[]>;
  findCommandReceipt(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<AttendanceCommandReceipt | null>;
  findAttendanceEventByKey(
    attendanceId: string,
    idempotencyKey: string,
  ): Promise<StoredAttendanceEvent | null>;
  findAttendanceHistorySnapshot(
    attendanceId: string,
  ): Promise<AttendanceEventHistorySnapshot | null>;
  saveAttendance(
    attendanceId: string,
    expectedVersion: bigint,
    next: AttendanceSnapshot,
  ): Promise<boolean>;
  appendAttendanceEvent(event: NewAttendanceEvent): Promise<void>;
  appendCommandReceipt(
    attendanceId: string,
    receipt: AttendanceCommandReceipt,
  ): Promise<void>;
  listAttendanceEvents(sessionIdSnapshot: string): Promise<StoredAttendanceEvent[]>;
  findHistoryOwnerSnapshot(sessionIdSnapshot: string): Promise<string | null>;
  setSessionStatus(sessionId: string, status: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  countOwnedSessions(userId: string): Promise<number>;
  countAssignedAttendances(userId: string): Promise<number>;
  deleteUser(userId: string): Promise<void>;
  findDispatch(dispatchId: string): Promise<AutomatedDispatchRecord | null>;
  findOpenDispatch(attendanceId: string): Promise<AutomatedDispatchRecord | null>;
  insertDispatch(dispatch: AutomatedDispatchRecord): Promise<void>;
  updateDispatch(dispatch: AutomatedDispatchRecord): Promise<void>;
  appendDispatchEvent(event: AutomatedDispatchEvent): Promise<void>;
  getScheduledDispatch(
    scheduleId: string,
  ): Promise<ScheduledDispatchRecord | null>;
  saveScheduledDispatch(dispatch: ScheduledDispatchRecord): Promise<void>;
}

export interface AttendanceRepository {
  transaction<T>(
    work: (transaction: AttendanceTransaction) => Promise<T>,
  ): Promise<T>;
}
