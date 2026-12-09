import { NextResponse, NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { z } from "zod";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";
import type { Server } from "socket.io";
import { isControlledTestMode, isIsolatedDevMode } from "@/lib/runtime-mode";

const broadcastBodySchema = z.object({
    recipients: z.array(z.string()),
    message: z.string().min(1),
    delay: z.number().optional()
});

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }
        if (isControlledTestMode()) {
            return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
        }
        if (isIsolatedDevMode()) {
            return NextResponse.json({ status: false, error: "ISOLATED_DEV_BROADCAST_BLOCKED" }, { status: 503 });
        }

        const { sessionId } = await params;
        const body = await request.json();

        const parseResult = broadcastBodySchema.safeParse(body);
        if (!parseResult.success) {
            return NextResponse.json({ error: parseResult.error.flatten() }, { status: 400 });
        }

        const { recipients, message, delay } = parseResult.data;
        if (recipients.length === 0) {
            return NextResponse.json({ error: "At least one recipient is required" }, { status: 400 });
        }

        const canSend = await canAccessSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden", error: "Forbidden" }, { status: 403 });
        }

        const instance = waManager.getInstance(sessionId);
        if (!instance?.socket) {
            return NextResponse.json({ status: false, message: "Session not ready", error: "Session not ready" }, { status: 503 });
        }

        const messageContent: AnyMessageContent = { text: message };
        const outcome = await sendManuallyOnce({
            sessionId,
            jid: recipients[0],
            additionalJids: recipients.slice(1),
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, recipients, request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "broadcast", recipients, message, delay })),
            send: async () => {
                const log = await prisma.broadcastLog.create({
                    data: {
                        sessionId,
                        message,
                        total: recipients.length,
                        delay: delay || 2000,
                        status: "running",
                        recipients: {
                            create: recipients.map(jid => ({ jid, status: "pending" }))
                        }
                    },
                    include: { recipients: true }
                });
                const io = (globalThis as typeof globalThis & { io?: Server }).io;
                const broadcastId = log.id;

                if (io) {
                    io.to(sessionId).emit("broadcast.progress", {
                        broadcastId,
                        status: "running",
                        total: recipients.length,
                        sent: 0,
                        failed: 0,
                        current: null,
                        progress: 0,
                        startedAt: log.startedAt.toISOString()
                    });
                }

                void (async () => {
                    let sent = 0;
                    let failed = 0;
                    const errors: { jid: string; error: string }[] = [];

                    for (let i = 0; i < recipients.length; i++) {
                        const jid = recipients[i];
                        try {
                            await guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [jid], request.headers.get("Idempotency-Key"));
                        } catch (error: unknown) {
                            failed++;
                            const message = error instanceof Error ? error.message : "Attendance authorization unavailable";
                            errors.push({ jid, error: message });
                            await prisma.broadcastRecipient.updateMany({
                                where: { broadcastLogId: broadcastId, jid },
                                data: { status: "failed", error: message }
                            });
                            await prisma.broadcastLog.update({
                                where: { id: broadcastId },
                                data: { status: "cancelled", sent, failed, completedAt: new Date() }
                            });
                            if (io) {
                                io.to(sessionId).emit("broadcast.progress", {
                                    broadcastId,
                                    status: "cancelled",
                                    total: recipients.length,
                                    sent,
                                    failed,
                                    errors,
                                    current: jid,
                                    progress: Math.round(((sent + failed) / recipients.length) * 100),
                                    completedAt: new Date().toISOString()
                                });
                            }
                            return;
                        }
                        try {
                            await instance.socket!.sendMessage(jid, messageContent);
                            sent++;
                            await prisma.broadcastRecipient.updateMany({
                                where: { broadcastLogId: broadcastId, jid },
                                data: { status: "sent", sentAt: new Date() }
                            });
                        } catch (error: unknown) {
                            failed++;
                            const message = error instanceof Error ? error.message : "Unknown error";
                            errors.push({ jid, error: message });
                            console.error(`Failed to send broadcast to ${jid}`, error);
                            await prisma.broadcastRecipient.updateMany({
                                where: { broadcastLogId: broadcastId, jid },
                                data: { status: "failed", error: message }
                            });
                        }

                        const progress = Math.round(((sent + failed) / recipients.length) * 100);
                        await prisma.broadcastLog.update({ where: { id: broadcastId }, data: { sent, failed } });
                        if (io) {
                            io.to(sessionId).emit("broadcast.progress", {
                                broadcastId,
                                status: "running",
                                total: recipients.length,
                                sent,
                                failed,
                                current: jid,
                                progress
                            });
                        }

                        if (i < recipients.length - 1) {
                            const baseDelay = delay || 2000;
                            const randomDelay = baseDelay + Math.floor(Math.random() * (baseDelay * 0.5));
                            await new Promise(resolve => setTimeout(resolve, randomDelay));
                        }
                    }

                    await prisma.broadcastLog.update({
                        where: { id: broadcastId },
                        data: { status: "completed", sent, failed, completedAt: new Date() }
                    });
                    if (io) {
                        io.to(sessionId).emit("broadcast.progress", {
                            broadcastId,
                            status: "completed",
                            total: recipients.length,
                            sent,
                            failed,
                            errors,
                            progress: 100,
                            completedAt: new Date().toISOString()
                        });
                    }
                    console.log(`Broadcast ${broadcastId} completed: ${sent} sent, ${failed} failed out of ${recipients.length}`);
                })().catch(error => console.error("Broadcast processing error", error));

                return { broadcastId: log.id, total: recipients.length };
            }
        });

        return NextResponse.json({
            status: true,
            message: outcome.duplicate ? "Broadcast request was already processed" : "Broadcast started",
            duplicate: outcome.duplicate,
            data: outcome.result
        });

    } catch (e) {
        if (e instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: e.message, error: e.code }, { status: e.status });
        }
        console.error("Broadcast error", e);
        return NextResponse.json({ status: false, message: "Failed to start broadcast", error: "Failed to start broadcast" }, { status: 500 });
    }
}
