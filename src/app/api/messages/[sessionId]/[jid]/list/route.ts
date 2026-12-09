import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Send formatted text message with options (List/Button alternative)
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; jid: string }> }
) {
    try {
        const { sessionId, jid: rawJid } = await params;
        const jid = decodeURIComponent(rawJid);

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const { title, options, footer } = body;

        if (!title || !options || !Array.isArray(options)) {
            return NextResponse.json({ status: false, message: "title and options (array) are required", error: "title and options (array) are required" }, { status: 400 });
        }

        if (options.length === 0) {
            return NextResponse.json({ status: false, message: "At least one option is required", error: "At least one option is required" }, { status: 400 });
        }

        // Check if user can access this session
        const canSend = await canAccessSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot send messages from this session", error: "Forbidden - Cannot send messages from this session" }, { status: 403 });
        }

        const instance = waManager.getInstance(sessionId);
        if (!instance?.socket) {
            return NextResponse.json({ status: false, message: "Session not ready", error: "Session not ready" }, { status: 503 });
        }

        // Format text with title and options list
        let formattedText = `*${title}*\n\n`;
        options.forEach((option: string, index: number) => {
            formattedText += `${index + 1}. ${option}\n`;
        });
        if (footer) {
            formattedText += `\n_${footer}_`;
        }

        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [jid], request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "list", jid, title, options, footer })),
            send: () => instance.socket!.sendMessage(jid, {
                text: formattedText
            })
        });

        return NextResponse.json({ status: true, message: outcome.duplicate ? "Message was already sent" : "Operation successful", duplicate: outcome.duplicate });

    } catch (error: unknown) {
        if (error instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        }
        console.error("Send list error:", error);
        return NextResponse.json({ status: false, message: "Failed to send list message", error: "Failed to send list message" }, { status: 500 });
    }
}
