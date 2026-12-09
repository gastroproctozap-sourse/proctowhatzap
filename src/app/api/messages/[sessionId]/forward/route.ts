import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { proto } from "@whiskeysockets/baileys";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Forward message to other chats
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const { sessionId } = await params;
        const body = await request.json();
        const { fromJid, messageId, toJids } = body;

        if (!fromJid || !messageId || !toJids || !Array.isArray(toJids)) {
             return NextResponse.json({ status: false, message: "fromJid, messageId, and toJids (array) are required", error: "fromJid, messageId, and toJids (array) are required" }, { status: 400 });
        }
        
        if (toJids.length === 0) {
            return NextResponse.json({ status: false, message: "At least one recipient is required", error: "At least one recipient is required" }, { status: 400 });
        }

        // Check if user can access this session
        const canSend = await canAccessSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot send messages from this session", error: "Forbidden - Cannot send messages from this session" }, { status: 403 });
        }

        const sourceAccess = await attendanceService.getAttendance(
            { userId: user.id, authMethod: user.authMethod },
            sessionId,
            fromJid,
        );
        if (!sourceAccess.ok) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot forward from this conversation", error: "Forbidden" }, { status: 403 });
        }

        const instance = waManager.getInstance(sessionId);
        if (!instance?.socket) {
            return NextResponse.json({ status: false, message: "Session not ready", error: "Session not ready" }, { status: 503 });
        }

        const outcome = await sendManuallyOnce({
            sessionId,
            jid: toJids[0],
            additionalJids: toJids.slice(1),
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, toJids, request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "forward", fromJid, messageId, toJids })),
            send: async () => {
                for (const toJid of toJids) {
                    await guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [toJid], request.headers.get("Idempotency-Key"));
                    await instance.socket!.sendMessage(toJid, {
                        forward: {
                            key: {
                                remoteJid: fromJid,
                                fromMe: false,
                                id: messageId
                            },
                            message: {} as proto.IMessage
                        }
                    });
                }
                return toJids.length;
            }
        });

        return NextResponse.json({
            status: true,
            message: outcome.duplicate ? "Forward request was already processed" : `Message forwarded to ${toJids.length} recipient(s)`,
            duplicate: outcome.duplicate
        });

    } catch (error: unknown) {
        if (error instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        }
        console.error("Forward message error:", error);
        return NextResponse.json({ status: false, message: "Failed to forward message", error: "Failed to forward message" }, { status: 500 });
    }
}
