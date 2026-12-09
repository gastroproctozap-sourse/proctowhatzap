import { prisma } from "@/lib/prisma";
import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { getAuthenticatedUser, isSessionOwner } from "@/lib/api-auth";
import { canDeleteSession } from "@/lib/session-deletion";
import { isControlledTestMode } from "@/lib/runtime-mode";

// GET: Retrieve session settings
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    const { sessionId } = await params;

    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const canAccess = await isSessionOwner(user.id, user.role, sessionId);
        if (!canAccess) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot access this session", error: "Forbidden - Cannot access this session" }, { status: 403 });
        }

        const session = await prisma.session.findUnique({
            where: { sessionId },
            select: { config: true }
        });

        if (!session) {
            return NextResponse.json({ status: false, message: "Session not found", error: "Session not found" }, { status: 404 });
        }

        return NextResponse.json({ status: true, message: "Session settings fetched successfully", data: session });
    } catch (e) {
        console.error("Get session settings error:", e);
        return NextResponse.json({ status: false, message: "Failed to get settings", error: "Failed to get settings" }, { status: 500 });
    }
}

// PATCH: Update session settings
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    const { sessionId } = await params;

    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        // Check if user can access this session
        const canAccess = await isSessionOwner(user.id, user.role, sessionId);
        if (!canAccess) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot access this session", error: "Forbidden - Cannot access this session" }, { status: 403 });
        }
        if (isControlledTestMode()) {
            return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
        }

        const body = await request.json();
        const { config } = body;

        const updated = await prisma.session.update({
            where: { sessionId },
            data: { config }
        });

        // Update active instance if exists
        const instance = waManager.getInstance(sessionId);
        if (instance) {
            // In a real app we might update internal instance state
        }

        return NextResponse.json({ status: true, message: "Session settings updated successfully", data: updated });

    } catch (e) {
        console.error("Update session settings error:", e);
        return NextResponse.json({ status: false, message: "Failed to update settings", error: "Failed to update settings" }, { status: 500 });
    }
}

// DELETE: Delete a session
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    if (isControlledTestMode()) {
        return NextResponse.json(
            { status: false, message: "Session deletion is disabled in controlled test mode." },
            { status: 503 },
        );
    }

    const { sessionId } = await params;

    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const session = await prisma.session.findUnique({
            where: { sessionId },
            select: { sessionId: true, userId: true }
        });
        if (!session) {
            return NextResponse.json({ status: false, message: "Session not found", error: "Session not found" }, { status: 404 });
        }

        if (!canDeleteSession(user.id, user.role, session.userId)) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot delete this session", error: "Forbidden - Cannot delete this session" }, { status: 403 });
        }

        await waManager.deleteSession(session.sessionId);

        return NextResponse.json({ status: true, message: "Session deleted successfully" });

    } catch (e) {
        console.error("Delete session error:", e);
        return NextResponse.json({ status: false, message: "Failed to delete session", error: "Failed to delete session" }, { status: 500 });
    }
}
