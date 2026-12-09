import { Server, type Socket } from "socket.io";
import { logger } from "../lib/logger";
import { getToken } from "next-auth/jwt";
import { isSessionOwner } from "../lib/api-auth";
import { findAppUserById } from "../lib/users-store";
import { attendanceService } from "../modules/whatsapp/ai/attendance-runtime-service";
import { attendanceConversationRoom } from "../lib/attendance-socket";

type SocketUser = { id: string; role: string };
type AttendanceRoomMembership = { sessionId: string; remoteJid: string; room: string };

export type SocketSetupDependencies = {
  authenticate(socket: Socket): Promise<SocketUser | null>;
  isSessionOwner(user: SocketUser, sessionId: string): Promise<boolean>;
  getAttendance(
    user: SocketUser,
    sessionId: string,
    remoteJid: string,
  ): Promise<{ ok: boolean; value?: { state: string; assignedUserId: string | null } }>;
};

const productionDependencies: SocketSetupDependencies = {
  async authenticate(socket) {
    const headers = new Headers();
    const cookie = socket.request.headers.cookie;
    if (cookie) headers.set("cookie", cookie);

    const request = { headers };
    const token =
      (await getToken({ req: request, secret: process.env.AUTH_SECRET, secureCookie: true })) ??
      (await getToken({ req: request, secret: process.env.AUTH_SECRET, secureCookie: false }));
    if (typeof token?.id !== "string") return null;

    const user = await findAppUserById(token.id);
    return user ? { id: user.id, role: user.role } : null;
  },
  isSessionOwner: (user, sessionId) => isSessionOwner(user.id, user.role, sessionId),
  getAttendance: (user, sessionId, remoteJid) =>
    attendanceService.getAttendance(
      { userId: user.id, authMethod: "session" },
      sessionId,
      remoteJid,
    ),
};

export function setupSocket(
  io: Server,
  dependencies: SocketSetupDependencies = productionDependencies,
) {
  io.use(async (socket, next) => {
    try {
      const user = await dependencies.authenticate(socket);
      if (!user || typeof user.id !== "string" || typeof user.role !== "string") {
        return next(new Error("Unauthorized"));
      }
      socket.data.user = user;
      next();
    } catch (error) {
      logger.error("Socket", "Authentication failed:", error);
      next(new Error("Unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user as SocketUser;
    socket.join(`user:${user.id}`);
    logger.info("Socket", "Client connected:", socket.id);

    const getCurrentUser = async (): Promise<SocketUser | null> => {
      try {
        const currentUser = await dependencies.authenticate(socket);
        if (!currentUser || currentUser.id !== user.id) {
          socket.disconnect(true);
          return null;
        }
        socket.data.user = currentUser;
        return currentUser;
      } catch (error) {
        logger.error("Socket", `Failed to refresh authorization for ${socket.id}:`, error);
        socket.disconnect(true);
        return null;
      }
    };

    socket.on("disconnect", () => {
      logger.info("Socket", "Client disconnected:", socket.id);
    });

    socket.on("join-session", async (sessionId: unknown, acknowledge: unknown) => {
      if (typeof sessionId !== "string" || sessionId.length === 0 || sessionId.length > 191) return;

      try {
        const currentUser = await getCurrentUser();
        if (!currentUser) return;
        if (!(await dependencies.isSessionOwner(currentUser, sessionId))) {
          socket.emit("session-access-denied", { sessionId });
          return;
        }
        await socket.join(sessionId);
        if (typeof acknowledge === "function") acknowledge({ ok: true });
      } catch (error) {
        logger.error("Socket", `Failed to authorize session room for ${socket.id}:`, error);
        socket.emit("session-access-denied", { sessionId });
      }
    });

    socket.on("leave-session", (sessionId: unknown) => {
      if (typeof sessionId === "string" && sessionId.length > 0) void socket.leave(sessionId);
    });

    socket.on("join-conversation", async (input: unknown) => {
      if (
        !input ||
        typeof input !== "object" ||
        !("sessionId" in input) ||
        !("remoteJid" in input) ||
        typeof input.sessionId !== "string" ||
        typeof input.remoteJid !== "string" ||
        input.sessionId.length === 0 ||
        input.sessionId.length > 191 ||
        input.remoteJid.length === 0 ||
        input.remoteJid.length > 256
      ) return;

      try {
        const currentUser = await getCurrentUser();
        if (!currentUser) return;
        if (currentUser.role === "SUPERADMIN" || await dependencies.isSessionOwner(currentUser, input.sessionId)) {
          return;
        }
        const access = await dependencies.getAttendance(currentUser, input.sessionId, input.remoteJid);
        if (
          !access.ok ||
          access.value?.state !== "HUMAN_ACTIVE" ||
          access.value.assignedUserId !== currentUser.id
        ) {
          socket.emit("conversation-access-denied", { sessionId: input.sessionId });
          return;
        }

        const room = attendanceConversationRoom(input.sessionId, input.remoteJid, currentUser.id);
        await socket.join(room);
        const memberships = (socket.data.attendanceRooms as AttendanceRoomMembership[] | undefined) ?? [];
        if (!memberships.some(entry => entry.room === room)) {
          socket.data.attendanceRooms = [
            ...memberships,
            { sessionId: input.sessionId, remoteJid: input.remoteJid, room },
          ];
        }
      } catch (error) {
        logger.error("Socket", `Failed to authorize conversation room for ${socket.id}:`, error);
        socket.emit("conversation-access-denied", { sessionId: input.sessionId });
      }
    });

    socket.on("leave-conversation", (input: unknown) => {
      if (
        !input ||
        typeof input !== "object" ||
        !("sessionId" in input) ||
        !("remoteJid" in input) ||
        typeof input.sessionId !== "string" ||
        typeof input.remoteJid !== "string"
      ) return;
      const room = attendanceConversationRoom(input.sessionId, input.remoteJid, user.id);
      void socket.leave(room);
      const memberships = (socket.data.attendanceRooms as AttendanceRoomMembership[] | undefined) ?? [];
      socket.data.attendanceRooms = memberships.filter(entry => entry.room !== room);
    });
  });
}

export async function revokeUserAttendanceRooms(
  io: Server | undefined,
  userId: string,
  sessionId?: string,
): Promise<void> {
  if (!io || !userId) return;
  const sockets = await io.in(`user:${userId}`).fetchSockets();
  for (const socket of sockets) {
    const memberships = (socket.data.attendanceRooms as AttendanceRoomMembership[] | undefined) ?? [];
    const revoked = memberships.filter(entry => !sessionId || entry.sessionId === sessionId);
    for (const membership of revoked) await socket.leave(membership.room);
    socket.data.attendanceRooms = memberships.filter(entry => sessionId && entry.sessionId !== sessionId);
  }
}

export async function revokeUserSockets(io: Server | undefined, userId: string): Promise<void> {
  if (!io || !userId) return;
  await io.in(`user:${userId}`).disconnectSockets(true);
}
