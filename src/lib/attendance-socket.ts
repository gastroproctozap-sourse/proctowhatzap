import { createHash } from "node:crypto";
import { logger } from "@/lib/logger";

type MessageUpdate = {
  remoteJid?: unknown;
  [key: string]: unknown;
};

type SocketBroadcast = {
  to?(room: string): SocketBroadcast;
  emit(event: string, payload: unknown): unknown;
};

type SocketEmitter = {
  to(room: string): SocketBroadcast;
};

type SocketRoomOperator = {
  socketsLeave(room: string): unknown;
};

type AttendanceSocketServer = SocketEmitter & {
  in(room: string): SocketRoomOperator;
};

export function attendanceConversationRoom(
  sessionExternalId: string,
  remoteJid: string,
  userId: string,
): string {
  const digest = createHash("sha256")
    .update(sessionExternalId)
    .update("\0")
    .update(remoteJid)
    .update("\0")
    .update(userId)
    .digest("hex");
  return `attendance-chat:${digest}`;
}

export function emitAttendanceUpdate(
  io: SocketEmitter | undefined,
  sessionId: string,
  update: { type: "queue" | "state" | "access"; jid?: string },
  userIds: string[] = [],
): void {
  if (!io || !sessionId) return;
  let target = io.to(sessionId);
  for (const userId of new Set(userIds.filter(Boolean))) {
    target = target.to?.(`user:${userId}`) ?? io.to(`user:${userId}`);
  }
  target.emit("attendance:update", { sessionId, ...update });
}

export function emitHumanReferralUpdate(
  io: SocketEmitter | undefined,
  sessionId: string,
  userIds: string[],
): void {
  if (!io || !sessionId) return;
  for (const userId of new Set(userIds.filter(Boolean))) {
    io.to(`user:${userId}`).emit("attendance:update", {
      sessionId,
      type: "queue",
    });
  }
}

export function removeAttendanceConversationRoom(
  io: AttendanceSocketServer | undefined,
  sessionId: string,
  remoteJid: string,
  userId: string,
): void {
  if (!io || !sessionId || !remoteJid || !userId) return;
  const room = attendanceConversationRoom(sessionId, remoteJid, userId);
  io.in(room).socketsLeave(room);
}

export async function emitConversationMessageUpdates(
  io: SocketEmitter | undefined,
  sessionExternalId: string,
  messages: MessageUpdate[],
  resolveAssignedUserId: (remoteJid: string) => Promise<string | null>,
): Promise<void> {
  if (!io || messages.length === 0) return;

  io.to(sessionExternalId).emit("message.update", messages);

  const messagesByJid = new Map<string, MessageUpdate[]>();
  for (const message of messages) {
    if (typeof message.remoteJid !== "string" || message.remoteJid.length === 0) {
      continue;
    }
    const conversationMessages = messagesByJid.get(message.remoteJid) ?? [];
    conversationMessages.push(message);
    messagesByJid.set(message.remoteJid, conversationMessages);
  }

  for (const [jid, conversationMessages] of messagesByJid) {
    try {
      const userId = await resolveAssignedUserId(jid);
      if (userId) {
        io.to(attendanceConversationRoom(sessionExternalId, jid, userId))
          .emit("message.update", conversationMessages);
      }
    } catch (error) {
      logger.error("Socket", "Failed to resolve current handler for message update:", error);
    }
  }
}
