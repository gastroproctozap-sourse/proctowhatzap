import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { redactSharedSession } from "@/lib/session-privacy";
import { isControlledTestMode, isControlledWhatsAppTestSession, isTf02TestSessionId } from "@/lib/runtime-mode";

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const resolvedParams = await params;
        const sessionId = resolvedParams.sessionId;

        // Verify access
        const canAccess = await canAccessSession(user.id, user.role, sessionId);
        if (!canAccess) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot access this session", error: "Forbidden - Cannot access this session" }, { status: 403 });
        }

        // Get DB Session
        const session = await prisma.session.findUnique({
            where: { sessionId },
            include: {
                botConfig: true,
                webhooks: true,
                _count: {
                    select: {
                        groups: true,
                        messages: true,
                        contacts: true,
                        autoReplies: true,
                        scheduledMessages: true
                    }
                }
            }
        });

        if (!session) {
            return NextResponse.json({ status: false, message: "Session not found", error: "Session not found" }, { status: 404 });
        }

        const isOwner = await isSessionOwner(user.id, user.role, sessionId);
        // Get Live Instance Data
        const instanceAccessBlocked = isControlledTestMode()
            && isTf02TestSessionId(sessionId)
            && !isControlledWhatsAppTestSession(sessionId);
        const instance = instanceAccessBlocked ? undefined : waManager.getInstance(sessionId);
        const isConnected = instance?.status === "CONNECTED";

        let uptime = 0;
        if (isConnected && instance?.startTime) {
            uptime = Math.floor((new Date().getTime() - instance.startTime.getTime()) / 1000); // in seconds
        }

        let me = null;
        if (isConnected && instance?.socket?.user) {
            me = instance.socket.user;
        }

        const status = instanceAccessBlocked ? "UNKNOWN" : instance?.status
            || (isControlledTestMode()
                && isTf02TestSessionId(sessionId)
                && ["CONNECTED", "SCAN_QR"].includes(session.status)
                ? "STOPPED"
                : session.status);

        return NextResponse.json({
            status: true,
            message: "Session details retrieved successfully",
            data: {
                ...(isOwner ? session : redactSharedSession(session)),
                qr: isOwner && instance?.status === "SCAN_QR" ? instance.qr : null,
                status,
                uptime,
                me,
                hasInstance: instanceAccessBlocked ? null : !!instance,
                pairingCode: isOwner ? instance?.pairingCode || null : null
            }
        });

    } catch (error) {
        console.error("Get session details error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error", error: "Internal Server Error" }, { status: 500 });
    }
}
