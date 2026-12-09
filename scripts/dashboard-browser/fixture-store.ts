import type { Server, Socket } from "socket.io";

export const fixtureSessionId = "synthetic-dashboard-session";
export const fixtureJid = "12025550123@s.whatsapp.net";
export const fixtureUsers = {
  owner: { id: "owner", name: "Synthetic Owner", email: "owner@example.test", role: "OWNER" },
  "handler-a": { id: "handler-a", name: "Reception A", email: "handler-a@example.test", role: "STAFF" },
  "handler-b": { id: "handler-b", name: "Reception B", email: "handler-b@example.test", role: "STAFF" },
  reader: { id: "reader", name: "Synthetic Reader", email: "reader@example.test", role: "STAFF" },
} as const;

export type FixtureUserId = keyof typeof fixtureUsers;
export type FixtureUser = (typeof fixtureUsers)[FixtureUserId];
export type FixtureMessage = {
  id: string;
  sessionId: string;
  remoteJid: string;
  keyId: string;
  content: string;
  fromMe: boolean;
  timestamp: string;
  type: string;
  status: string;
  pushName: string | null;
  mediaUrl: string | null;
  quoteId: string | null;
  quoted: null;
};

type FixtureState = {
  attendance: {
    state: "AUTOMATED" | "HUMAN_ACTIVE";
    assignedUserId: string | null;
    version: number;
    referralActive: boolean;
  };
  handlers: Record<FixtureUserId, { canHandle: boolean }>;
  messages: FixtureMessage[];
  idempotencyKeys: Set<string>;
  commandKeys: Set<string>;
};

type FixtureGlobals = typeof globalThis & {
  __waAkgDashboardFixture?: FixtureState;
  io?: Server;
};

function initialState(): FixtureState {
  return {
    attendance: {
      state: "AUTOMATED",
      assignedUserId: null,
      version: 1,
      referralActive: true,
    },
    handlers: {
      owner: { canHandle: true },
      "handler-a": { canHandle: true },
      "handler-b": { canHandle: true },
      reader: { canHandle: false },
    },
    messages: [{
      id: "synthetic-message-1",
      sessionId: fixtureSessionId,
      remoteJid: fixtureJid,
      keyId: "synthetic-message-1",
      content: "This is a synthetic request for reception.",
      fromMe: false,
      timestamp: "2026-11-12T12:00:00.000Z",
      type: "TEXT",
      status: "RECEIVED",
      pushName: "Synthetic Contact",
      mediaUrl: null,
      quoteId: null,
      quoted: null,
    }],
    idempotencyKeys: new Set(),
    commandKeys: new Set(),
  };
}

export function getFixtureState(): FixtureState {
  const runtime = globalThis as FixtureGlobals;
  runtime.__waAkgDashboardFixture ??= initialState();
  return runtime.__waAkgDashboardFixture;
}

export function getFixtureIo() {
  return (globalThis as FixtureGlobals).io;
}

export function getFixtureUserById(userId: string) {
  return getFixtureUser(userId);
}

export function getFixtureUser(userId: unknown): FixtureUser | null {
  if (typeof userId !== "string" || !(userId in fixtureUsers)) return null;
  return fixtureUsers[userId as FixtureUserId];
}

export function getFixtureUserFromCookie(cookie: string | undefined): FixtureUser | null {
  const match = cookie?.match(/(?:^|;\s*)wa-akg-browser-user=([^;]+)/);
  if (!match) return null;
  try {
    return getFixtureUser(decodeURIComponent(match[1]));
  } catch {
    return null;
  }
}

export function canViewFixtureConversation(user: FixtureUser, state = getFixtureState()): boolean {
  if (user.role === "OWNER") return true;
  if (!state.handlers[user.id as FixtureUserId]?.canHandle) return false;
  if (state.attendance.state === "HUMAN_ACTIVE") {
    return state.attendance.assignedUserId === user.id;
  }
  return state.attendance.referralActive;
}

export function getFixtureSocketUser(socket: Socket): FixtureUser | null {
  return getFixtureUserFromCookie(socket.request.headers.cookie);
}
