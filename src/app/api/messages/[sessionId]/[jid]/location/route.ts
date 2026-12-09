import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession } from "@/lib/api-auth";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { fireSentWebhook } from "@/lib/webhook";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";

// POST: Send location message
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
        const { latitude, longitude, name, address } = body;

        if (latitude === undefined || longitude === undefined) {
            return NextResponse.json({ status: false, message: "latitude and longitude are required", error: "latitude and longitude are required" }, { status: 400 });
        }

        // Validate latitude and longitude ranges
        if (latitude < -90 || latitude > 90) {
            return NextResponse.json({ status: false, message: "Latitude must be between -90 and 90", error: "Latitude must be between -90 and 90" }, { status: 400 });
        }

        if (longitude < -180 || longitude > 180) {
            return NextResponse.json({ status: false, message: "Longitude must be between -180 and 180", error: "Longitude must be between -180 and 180" }, { status: 400 });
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

        // Send location message
        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: user.authMethod }, sessionId, [jid], request.headers.get("Idempotency-Key")),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "location", jid, latitude, longitude, name, address })),
            send: () => instance.socket!.sendMessage(jid, {
                location: {
                    degreesLatitude: latitude,
                    degreesLongitude: longitude,
                    name: name || undefined,
                    address: address || undefined
                }
            })
        });

        // Fire webhook for sent message (non-blocking)
        if (!outcome.duplicate) {
            fireSentWebhook(sessionId, jid, { type: 'location', text: name || address || `${latitude},${longitude}` }, outcome.result).catch(() => {});
        }

        return NextResponse.json({ status: true, message: outcome.duplicate ? "Message was already sent" : "Operation successful", duplicate: outcome.duplicate });

    } catch (error: unknown) {
        if (error instanceof ManualSendError) {
            return NextResponse.json({ status: false, message: error.message, error: error.code }, { status: error.status });
        }
        console.error("Send location error:", error);
        return NextResponse.json({ status: false, message: "Failed to send location", error: "Failed to send location" }, { status: 500 });
    }
}
