import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { fireSentWebhook } from "@/lib/webhook";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Send poll message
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
        const { question, options, selectableCount } = body;

        if (!question || !options || !Array.isArray(options)) {
            return NextResponse.json({ status: false, message: "question and options (array) are required", error: "question and options (array) are required" }, { status: 400 });
        }

        if (options.length < 2 || options.length > 12) {
            return NextResponse.json({ status: false, message: "Poll must have between 2 and 12 options", error: "Poll must have between 2 and 12 options" }, { status: 400 });
        }

        const count = selectableCount || 1;
        if (count < 1 || count > options.length) {
            return NextResponse.json({ status: false, message: "selectableCount must be between 1 and number of options", error: "selectableCount must be between 1 and number of options" }, { status: 400 });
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

        // Send poll message
        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [jid], request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "poll", jid, question, options, selectableCount: count })),
            send: () => instance.socket!.sendMessage(jid, {
                poll: {
                    name: question,
                    values: options,
                    selectableCount: count
                }
            })
        });

        // Fire webhook for sent message (non-blocking)
        if (!outcome.duplicate) {
            fireSentWebhook(sessionId, jid, { type: 'poll', text: question }, outcome.result).catch(() => {});
        }

        return NextResponse.json({ status: true, message: outcome.duplicate ? "Message was already sent" : "Operation successful", duplicate: outcome.duplicate });

    } catch (error: unknown) {
        if (error instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        }
        console.error("Send poll error:", error);
        return NextResponse.json({ status: false, message: "Failed to send poll", error: "Failed to send poll" }, { status: 500 });
    }
}
