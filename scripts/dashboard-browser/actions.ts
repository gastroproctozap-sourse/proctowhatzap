"use server";

import { cookies } from "next/headers";
import {
  emitAttendanceUpdate,
  emitConversationMessageUpdates,
  emitHumanReferralUpdate,
} from "../../src/lib/attendance-socket";
import { revokeUserAttendanceRooms } from "../../src/server/socket";
import {
  canViewFixtureConversation,
  fixtureJid,
  fixtureSessionId,
  fixtureUsers,
  getFixtureIo,
  getFixtureState,
  getFixtureUser,
  type FixtureMessage,
  type FixtureUser,
  type FixtureUserId,
} from "./fixture-store";

async function getCurrentUser(): Promise<FixtureUser | null> {
  const cookieStore = await cookies();
  return getFixtureUser(cookieStore.get("wa-akg-browser-user")?.value);
}

function requireFixtureSession(sessionId: string): void {
  if (sessionId !== fixtureSessionId) throw new Error("Forbidden");
}

function visibleChatsFor(user: FixtureUser) {
  const state = getFixtureState();
  if (!canViewFixtureConversation(user, state)) return [];
  const lastMessage = state.messages[state.messages.length - 1];
  return [{
    jid: fixtureJid,
    name: "Synthetic Contact",
    notify: "Synthetic Contact",
    profilePic: null,
    humanReferral: state.attendance.state === "AUTOMATED" && state.attendance.referralActive,
    lastMessage: lastMessage
      ? { content: lastMessage.content, timestamp: lastMessage.timestamp, type: lastMessage.type }
      : undefined,
  }];
}

function isOwner(user: FixtureUser): boolean {
  return user.role === "OWNER";
}

function canSendAs(user: FixtureUser): boolean {
  const state = getFixtureState();
  return isOwner(user)
    || (state.attendance.state === "HUMAN_ACTIVE" && state.attendance.assignedUserId === user.id);
}

function attendanceValue(user: FixtureUser) {
  const state = getFixtureState();
  return {
    state: state.attendance.state,
    assignedUserId: state.attendance.assignedUserId,
    version: state.attendance.version,
    canSend: canSendAs(user),
  } as const;
}

function accessError(user: FixtureUser): string | null {
  return canViewFixtureConversation(user) ? null : "FORBIDDEN";
}

function updatedMessage(user: FixtureUser, text: string): FixtureMessage {
  return {
    id: `synthetic-message-${getFixtureState().messages.length + 1}`,
    sessionId: fixtureSessionId,
    remoteJid: fixtureJid,
    keyId: `synthetic-message-${getFixtureState().messages.length + 1}`,
    content: text,
    fromMe: true,
    timestamp: new Date().toISOString(),
    type: "TEXT",
    status: "SENT",
    pushName: user.name,
    mediaUrl: null,
    quoteId: null,
    quoted: null,
  };
}

export async function getChatsStatus(sessionId: string, limit = 50, before?: string, search?: string) {
  requireFixtureSession(sessionId);
  const user = await getCurrentUser();
  if (!user) throw new Error("Unauthorized");
  const chats = visibleChatsFor(user);
  const filtered = search
    ? chats.filter(chat => `${chat.name} ${chat.jid}`.toLowerCase().includes(search.toLowerCase()))
    : chats;
  const paged = before
    ? filtered.filter(chat => new Date(chat.lastMessage?.timestamp || 0).getTime() < new Date(before).getTime())
    : filtered;
  return paged.slice(0, limit);
}

export async function getChatMessages(sessionId: string, jid: string, limit = 50, before?: string) {
  requireFixtureSession(sessionId);
  if (jid !== fixtureJid) throw new Error("Forbidden");
  const user = await getCurrentUser();
  if (!user) throw new Error("Unauthorized");
  const error = accessError(user);
  if (error) throw new Error(error);
  const allMessages = getFixtureState().messages;
  const olderMessages = before
    ? allMessages.filter(message => new Date(message.timestamp).getTime() < new Date(before).getTime())
    : allMessages;
  const messages = olderMessages.slice(-limit);
  return { messages, hasMore: olderMessages.length > messages.length };
}

export async function getAttendanceStatus(sessionId: string, jid: string) {
  requireFixtureSession(sessionId);
  const user = await getCurrentUser();
  if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
  if (jid !== fixtureJid) return { ok: false as const, error: "FORBIDDEN" };
  const error = accessError(user);
  if (error) return { ok: false as const, error };
  return { ok: true as const, value: attendanceValue(user) };
}

export async function getAttendanceTransferCandidates(sessionId: string, jid: string) {
  requireFixtureSession(sessionId);
  const user = await getCurrentUser();
  const state = getFixtureState();
  if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
  if (
    jid !== fixtureJid
    || state.attendance.state !== "HUMAN_ACTIVE"
    || (!isOwner(user) && state.attendance.assignedUserId !== user.id)
  ) {
    return { ok: true as const, value: [] };
  }
  const value = (Object.keys(fixtureUsers) as FixtureUserId[])
    .filter(userId => userId !== state.attendance.assignedUserId && state.handlers[userId].canHandle)
    .map(userId => ({ userId, name: fixtureUsers[userId].name }));
  return { ok: true as const, value };
}

export async function changeAttendance(
  sessionId: string,
  jid: string,
  type: "assume" | "transfer" | "release",
  expectedVersion: number,
  idempotencyKey: string,
  targetUserId?: string,
) {
  requireFixtureSession(sessionId);
  const user = await getCurrentUser();
  const state = getFixtureState();
  if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
  if (jid !== fixtureJid) return { ok: false as const, error: "FORBIDDEN" };
  if (state.commandKeys.has(idempotencyKey)) {
    return { ok: true as const, value: attendanceValue(user) };
  }
  if (expectedVersion !== state.attendance.version) {
    return { ok: false as const, error: "VERSION_CONFLICT" };
  }

  const previousUserId = state.attendance.assignedUserId;
  if (type === "assume") {
    if (
      state.attendance.state !== "AUTOMATED"
      || !state.attendance.referralActive
      || (!isOwner(user) && !state.handlers[user.id as FixtureUserId]?.canHandle)
    ) {
      return { ok: false as const, error: "FORBIDDEN" };
    }
    state.attendance.state = "HUMAN_ACTIVE";
    state.attendance.assignedUserId = user.id;
  } else if (type === "transfer") {
    if (
      state.attendance.state !== "HUMAN_ACTIVE"
      || (!isOwner(user) && previousUserId !== user.id)
      || !targetUserId
      || !state.handlers[targetUserId as FixtureUserId]?.canHandle
    ) {
      return { ok: false as const, error: "FORBIDDEN" };
    }
    state.attendance.assignedUserId = targetUserId;
  } else {
    if (
      state.attendance.state !== "HUMAN_ACTIVE"
      || (!isOwner(user) && previousUserId !== user.id)
    ) {
      return { ok: false as const, error: "FORBIDDEN" };
    }
    state.attendance.state = "AUTOMATED";
    state.attendance.assignedUserId = null;
  }

  state.attendance.version += 1;
  state.commandKeys.add(idempotencyKey);
  const io = getFixtureIo();
  if (previousUserId && previousUserId !== state.attendance.assignedUserId) {
    await revokeUserAttendanceRooms(io, previousUserId, sessionId);
  }
  const recipients = [
    "owner",
    user.id,
    previousUserId,
    state.attendance.assignedUserId,
  ].filter((userId): userId is string => Boolean(userId));
  emitAttendanceUpdate(io, sessionId, { type: "state", jid }, recipients);
  emitHumanReferralUpdate(
    io,
    sessionId,
    (Object.keys(fixtureUsers) as FixtureUserId[])
      .filter(userId => state.handlers[userId].canHandle),
  );
  return { ok: true as const, value: attendanceValue(user) };
}

export async function sendChatMessage(
  sessionId: string,
  jid: string,
  text: string,
  idempotencyKey: string,
) {
  requireFixtureSession(sessionId);
  const user = await getCurrentUser();
  if (!user) throw new Error("Unauthorized");
  if (jid !== fixtureJid || !canSendAs(user)) throw new Error("Forbidden");
  const state = getFixtureState();
  if (state.idempotencyKeys.has(idempotencyKey)) return { success: true, duplicate: true };
  state.idempotencyKeys.add(idempotencyKey);
  const message = updatedMessage(user, text);
  state.messages.push(message);
  await emitConversationMessageUpdates(
    getFixtureIo(),
    sessionId,
    [message],
    async () => state.attendance.assignedUserId,
  );
  return { success: true, duplicate: false };
}

export async function sendMediaMessage(formData: FormData) {
  void formData;
  throw new Error("Media sending is not part of this synthetic browser scenario.");
}

export async function revokeBrowserTestHandler(userId: string) {
  const currentUser = await getCurrentUser();
  const state = getFixtureState();
  if (!currentUser || !isOwner(currentUser)) return { ok: false as const, error: "FORBIDDEN" };
  if (state.attendance.assignedUserId === userId) {
    return { ok: false as const, error: "TRANSFER_OR_RELEASE_BEFORE_REVOKING" };
  }
  const handler = getFixtureUser(userId);
  if (!handler) return { ok: false as const, error: "USER_NOT_FOUND" };
  state.handlers[userId as FixtureUserId].canHandle = false;
  await revokeUserAttendanceRooms(getFixtureIo(), userId, fixtureSessionId);
  emitAttendanceUpdate(getFixtureIo(), fixtureSessionId, { type: "access" }, [userId, "owner"]);
  emitHumanReferralUpdate(
    getFixtureIo(),
    fixtureSessionId,
    (Object.keys(fixtureUsers) as FixtureUserId[])
      .filter(id => state.handlers[id].canHandle),
  );
  return { ok: true as const };
}
