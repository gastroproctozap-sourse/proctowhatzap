import { NextResponse, NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, canSendSession } from "@/lib/api-auth";
import moment from "moment-timezone";
import { resolveSchedulerTimezone } from "@/lib/scheduler-timezone";
import { isControlledTestMode, isIsolatedDevMode } from "@/lib/runtime-mode";

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; scheduleId: string }> }
) {
    if (isControlledTestMode()) {
        return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
    }
    if (isIsolatedDevMode()) {
        return NextResponse.json({ status: false, error: "SCHEDULER_DISABLED" }, { status: 503 });
    }
    try {
        const { sessionId, scheduleId } = await params;
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const canSend = await canSendSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot schedule messages for this session", error: "Forbidden - Cannot schedule messages for this session" }, { status: 403 });
        }

        const body = await request.json();
        const { jid, content, sendAt, mediaUrl, mediaType, cronExpression, recurrenceRule } = body;

        if (!jid || (!content && !mediaUrl) || !sendAt) {
            return NextResponse.json({ status: false, message: "Missing required fields (JID, Content/Media, SendAt)", error: "Missing required fields" }, { status: 400 });
        }

        // Fetch system timezone
        const systemConfig = await prisma.systemConfig.findUnique({ where: { id: "default" } });
        const timezone = resolveSchedulerTimezone(systemConfig?.timezone);

        console.log(`[Scheduler:PUT] Received sendAt: ${sendAt}, using timezone: ${timezone}`);
        const utcDate = moment.tz(sendAt, timezone).toDate();
        console.log(`[Scheduler:PUT] Resolved UTC Date: ${utcDate.toISOString()}`);

        const msg = await prisma.scheduledMessage.findUnique({
            where: { id: scheduleId },
            include: { session: true }
        });

        if (!msg) {
            return NextResponse.json({ status: false, message: "Message not found", error: "Message not found" }, { status: 404 });
        }

        // Verify the schedule belongs to this session
        if (msg.session.sessionId !== sessionId) {
            return NextResponse.json({ status: false, message: "Schedule not found in this session", error: "Schedule not found in this session" }, { status: 404 });
        }

        if (msg.status === "PROCESSING") {
            return NextResponse.json({ status: false, message: "Message is currently being sent", error: "Message is currently being sent" }, { status: 409 });
        }

        if (isIsolatedDevMode()) {
            return NextResponse.json({ status: false, error: "SCHEDULER_DISABLED" }, { status: 503 });
        }
        const updateResult = await prisma.scheduledMessage.updateMany({
            where: { id: scheduleId, status: { not: "PROCESSING" } },
            data: {
                jid,
                content,
                sendAt: utcDate,
                mediaUrl: mediaUrl || null,
                mediaType: mediaType || null,
                cronExpression: cronExpression !== undefined ? cronExpression : msg.cronExpression,
                recurrenceRule: recurrenceRule !== undefined ? recurrenceRule : msg.recurrenceRule
            }
        });
        if (updateResult.count === 0) {
            return NextResponse.json({ status: false, message: "Message is currently being sent", error: "Message is currently being sent" }, { status: 409 });
        }

        const updated = await prisma.scheduledMessage.findUniqueOrThrow({ where: { id: scheduleId } });

        return NextResponse.json(updated);
    } catch (error) {
        console.error("Update schedule error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error", error: "Internal Server Error" }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; scheduleId: string }> }
) {
    if (isControlledTestMode()) {
        return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
    }
    try {
        const { sessionId, scheduleId } = await params;

        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const canSend = await canSendSession(user.id, user.role, sessionId);
        if (!canSend) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot access this session", error: "Forbidden - Cannot access this session" }, { status: 403 });
        }

        const msg = await prisma.scheduledMessage.findUnique({
            where: { id: scheduleId },
            include: { session: true }
        });

        if (!msg) {
            return NextResponse.json({ status: false, message: "Message not found", error: "Message not found" }, { status: 404 });
        }

        // Verify the schedule belongs to this session
        if (msg.session.sessionId !== sessionId) {
            return NextResponse.json({ status: false, message: "Schedule not found in this session", error: "Schedule not found in this session" }, { status: 404 });
        }

        if (msg.status === "PROCESSING") {
            return NextResponse.json({ status: false, message: "Message is currently being sent", error: "Message is currently being sent" }, { status: 409 });
        }

        const deleteResult = await prisma.scheduledMessage.deleteMany({
            where: { id: scheduleId, status: { not: "PROCESSING" } }
        });
        if (deleteResult.count === 0) {
            return NextResponse.json({ status: false, message: "Message is currently being sent", error: "Message is currently being sent" }, { status: 409 });
        }

        return NextResponse.json({ status: true, message: "Operation successful" });

    } catch {
        return NextResponse.json({ status: false, message: "Internal Server Error", error: "Internal Server Error" }, { status: 500 });
    }
}
