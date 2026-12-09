import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { ChatService } from "@/modules/whatsapp/chat.service";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";
import { createControlledWhatsAppTestJournal } from "@/modules/whatsapp/ai/synthetic-attendance-journal";
import { isControlledWhatsAppTestSession } from "@/lib/runtime-mode";

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string, jid: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const { sessionId, jid: rawJid } = await params;
        const jid = decodeURIComponent(rawJid);
        
        const body = await request.json();
        const { message, mentions, quotedMessageId } = body;

        if (!message) {
            return NextResponse.json({ status: false, message: "message is required", error: "message is required" }, { status: 400 });
        }

        const canSend = await canAccessSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot send messages from this session", error: "Forbidden - Cannot send messages from this session" }, { status: 403 });
        }

        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [jid], request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "text", jid, message, mentions, quotedMessageId })),
            controlledTestMessageType: "text",
            journal: isControlledWhatsAppTestSession(sessionId)
                ? await createControlledWhatsAppTestJournal()
                : undefined,
            send: () => ChatService.sendTextMessage(sessionId, jid, message, mentions, quotedMessageId)
        });

        return NextResponse.json({ status: true, message: outcome.duplicate ? "Message was already sent" : "Message sent successfully", duplicate: outcome.duplicate, data: outcome.result });
    } catch (error: unknown) {
        console.error("Send message error:", error);
        if (error instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        }
        const errorMsg = error instanceof Error ? error.message : "Failed to send message";
        return NextResponse.json({ status: false, message: errorMsg, error: errorMsg }, { status: 500 });
    }
}
