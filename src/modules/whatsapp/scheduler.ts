import { prisma } from "@/lib/prisma";
import { waManager } from "./manager";
import { logger } from "@/lib/logger";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { attendanceService, requireAttendanceHistoryProvider } from "./ai/attendance-runtime-service";
import { attendanceBlocksAutomation, dispatchIfAutomated } from "./ai/attendance-read-gate";
import { isScheduledSendingEnabled } from "@/lib/runtime-mode";

const checkScheduledMessages = async () => {
    if (!isScheduledSendingEnabled()) return;
    try {
        const now = new Date();
        logger.debug("Scheduler", `Checking for messages due before ${now.toISOString()}...`);

        const pendingMessages = await prisma.scheduledMessage.findMany({
            where: {
                status: "PENDING",
                sendAt: { lte: now }
            },
            include: { session: { select: { sessionId: true, userId: true } } }
        });

        if (pendingMessages.length > 0) {
            logger.info("Scheduler", `Found ${pendingMessages.length} pending messages.`);
        }

        for (const msg of pendingMessages) {
            if (!isScheduledSendingEnabled()) return;
            const instance = waManager.getInstance(msg.session.sessionId);

            if (instance?.socket) {
                try {
                    let content: AnyMessageContent;
                    if (msg.mediaUrl) {
                        const url = msg.mediaUrl;
                        const type = msg.mediaType || 'image'; // Default to image if null

                        const res = await fetch(url);
                        if (!res.ok) throw new Error(`Failed to fetch media from URL: ${res.status} ${res.statusText}`);
                        const buffer = Buffer.from(await res.arrayBuffer());

                        if (type === 'video') {
                            content = { video: buffer, caption: msg.content ?? undefined };
                        } else if (type === 'document') {
                            content = { document: buffer, caption: msg.content ?? undefined, fileName: url.split('/').pop() || 'file', mimetype: 'application/octet-stream' };
                        } else {
                            content = { image: buffer, caption: msg.content ?? undefined };
                        }
                    } else {
                        if (msg.content === null) throw new Error("Scheduled message content is missing");
                        content = { text: msg.content };
                    }

                    const socket = instance.socket;
                    const dispatched = await dispatchIfAutomated(
                        async () => {
                            // A missing history provider can leave external interventions
                            // unpersisted, so an AUTOMATED read alone is insufficient.
                            requireAttendanceHistoryProvider();
                            const blocked = await attendanceBlocksAutomation(attendanceService, { userId: msg.session.userId, authMethod: "session" }, msg.session.sessionId, msg.jid);
                            return blocked || !isScheduledSendingEnabled();
                        },
                        () => socket.sendMessage(msg.jid, content)
                    );
                    if (!dispatched) continue;

                    await prisma.scheduledMessage.update({
                        where: { id: msg.id },
                        data: { status: "SENT" }
                    });
                    logger.success("Scheduler", `Msg ${msg.id} sent to ${msg.jid}`);

                } catch (err) {
                    logger.error("Scheduler", `Failed to send scheduled msg ${msg.id}`, err);
                    await prisma.scheduledMessage.update({
                        where: { id: msg.id },
                        data: { status: "FAILED" }
                    });
                }
            } else {
                logger.warn("Scheduler", `Session ${msg.sessionId} not connected for scheduled msg ${msg.id}`);
                // Optionally mark as failed or leave pending
            }
        }
    } catch (e) {
        logger.error("Scheduler", "Error executing scheduler loop:", e);
    }
};

export function startScheduler() {
    if (!isScheduledSendingEnabled()) {
        logger.info("Scheduler", "Scheduler disabled.");
        return;
    }

    logger.info("Scheduler", "Starting Message Scheduler...");

    // Run immediately on start
    checkScheduledMessages();

    // Then run every 30 seconds
    setInterval(checkScheduledMessages, 30 * 1000);
}
