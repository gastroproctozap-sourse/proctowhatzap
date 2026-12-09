import type { AnyMessageContent, WAMessage } from "@whiskeysockets/baileys";
import type { Server } from "socket.io";
import { prisma } from "@/lib/prisma";
import { emitConversationMessageUpdates } from "@/lib/attendance-socket";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { createSyntheticTransport } from "./wa-akg-synthetic-transport";

if (process.env.WA_AKG_TEST_MODE !== "true" || process.env.WA_AKG_BROWSER_TEST_MODE === "true") {
  throw new Error("LAB_TRANSPORT_SAFE_MODE_REQUIRED");
}
const runId = process.env.WA_AKG_LAB_RUN_ID;
if (!runId) throw new Error("LAB_TRANSPORT_INVALID_RUN");

const transport = createSyntheticTransport(runId, {
  async persist(message) {
    await prisma.message.create({ data: message });
  },
  async emit(sessionId, message) {
    const io = (globalThis as typeof globalThis & { io?: Server }).io;
    if (!io) throw new Error("LAB_TRANSPORT_SOCKET_UNAVAILABLE");
    const result = await attendanceService.getAssignedHandler(sessionId, message.remoteJid);
    if (!result.ok) throw new Error("LAB_TRANSPORT_ASSIGNMENT_UNAVAILABLE");
    await emitConversationMessageUpdates(io, sessionId,
      [{ ...message, timestamp: message.timestamp.toISOString() }],
      async () => result.value,
    );
  },
});

export const waManager = {
  getInstance(sessionId: string) {
    return {
      socket: {
        user: { id: "synthetic@invalid.test" },
        sendMessage(jid: string, content: AnyMessageContent, options?: unknown) {
          if (options !== undefined &&
              (typeof options !== "object" || options === null || Object.keys(options).length > 0)) {
            throw new Error("LAB_TRANSPORT_OPTIONS_UNSUPPORTED");
          }
          return transport.send(sessionId, jid, content);
        },
      },
    };
  },
};

export async function onMessageSent(sessionId: string, message: WAMessage) {
  void sessionId;
  void message;
  // Deliberately no webhook or external side effect in the synthetic workspace.
}
