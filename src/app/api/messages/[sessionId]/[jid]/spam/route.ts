import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Send spam messages
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; jid: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const { sessionId, jid } = await params;
        const body = await request.json();
        const { message, count = 10, delay = 500 } = body; 
        
        if (!message) {
             return NextResponse.json({ status: false, message: "message is required", error: "message is required" }, { status: 400 });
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

        const decodedJid = decodeURIComponent(jid);

        const outcome = await sendManuallyOnce({
            sessionId,
            jid: decodedJid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [decodedJid], request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "repeat-send", jid: decodedJid, message, count, delay })),
            send: async () => {
                void (async () => {
                    for (let i = 0; i < count; i++) {
                        try {
                            await guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [decodedJid], request.headers.get("Idempotency-Key"));
                            await instance.socket!.sendMessage(decodedJid, { text: message });
                            await new Promise(resolve => setTimeout(resolve, delay));
                        } catch (error) {
                            console.error(`Spam failed ${i}`, error);
                        }
                    }
                })().catch(error => console.error("Repeated send processing error", error));
                return count;
            }
        });
        
        return NextResponse.json({
            status: true,
            message: outcome.duplicate ? "Repeated-send request was already processed" : `Bombing ${count} messages started`,
            duplicate: outcome.duplicate
        });

    } catch (e) {
        if (e instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: e.message, error: e.code }, { status: e.status });
        }
        console.error("Spam error", e);
        return NextResponse.json({ status: false, message: "Failed to start spam", error: "Failed to start spam" }, { status: 500 });
    }
}
