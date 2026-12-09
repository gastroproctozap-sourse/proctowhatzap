import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Send reaction to message
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; jid: string; messageId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const { sessionId, jid, messageId } = await params;
        const body = await request.json();
        const { emoji } = body;

        // Emoji empty string is valid (removes reaction)
        if (emoji === undefined) {
            return NextResponse.json({ status: false, message: "emoji is required", error: "emoji is required" }, { status: 400 });
        }

        const canSend = await canAccessSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot send messages from this session", error: "Forbidden - Cannot send messages from this session" }, { status: 403 });
        }

        const instance = waManager.getInstance(sessionId);
        if (!instance?.socket) {
            return NextResponse.json({ status: false, message: "Session not ready", error: "Session not ready" }, { status: 503 });
        }

        const decodedJid = decodeURIComponent(jid);

        // Send reaction (empty string removes reaction)
        // Note: fromMe is hardcoded to false as per previous implementation
        await sendManuallyOnce({
          sessionId, jid: decodedJid,
          idempotencyKey: request.headers.get("Idempotency-Key"),
          fingerprint: manualSendFingerprint(JSON.stringify({ kind: "reaction", jid: decodedJid, messageId, emoji })),
          beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [decodedJid], request.headers.get("Idempotency-Key")),
          send: () => instance.socket!.sendMessage(decodedJid, {
            react: {
                text: emoji,
                key: {
                    remoteJid: decodedJid,
                    fromMe: false,
                    id: messageId
                }
            }
          })
        });

        return NextResponse.json({ 
            success: true,
            message: emoji ? "Reaction sent" : "Reaction removed"
        });

    } catch (error) {
        if (error instanceof ManualSendError) return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        console.error("Send reaction error:", error);
        return NextResponse.json({ status: false, message: "Failed to send reaction", error: "Failed to send reaction" }, { status: 500 });
    }
}
