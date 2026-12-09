import { NextResponse, NextRequest } from "next/server";
import { waManager } from "@/modules/whatsapp/manager";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, getAccessibleSessions } from "@/lib/api-auth";
import {
    isControlledTestMode,
    isControlledWhatsAppTestMode,
    TF02_FRESH_TEST_SESSION_ID,
    TF02_SECOND_FRESH_TEST_SESSION_ID,
    TF02_TEST_SESSION_ID,
} from "@/lib/runtime-mode";

export const dynamic = 'force-dynamic';

// GET: Fetch sessions (filtered by user role)
export async function GET(request: NextRequest) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        // Get sessions based on user role
        const sessions = await getAccessibleSessions(user.id, user.role);
        return NextResponse.json({ status: true, message: "Sessions retrieved successfully", data: sessions });
    } catch (error) {
        console.error("Get sessions error:", error);
        return NextResponse.json({ status: false, message: "Failed to fetch sessions", error: "Failed to fetch sessions" }, { status: 500 });
    }
}

// POST: Create new session (always for the authenticated user)
export async function POST(request: NextRequest) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const { name, sessionId } = body;

        if (isControlledTestMode()) {
            if (user.role !== "SUPERADMIN" || user.authMethod !== "session") {
                return NextResponse.json({ status: false, error: "SUPERADMIN access is required" }, { status: 403 });
            }
            if (!isControlledWhatsAppTestMode()) {
                return NextResponse.json({ status: false, error: "TF02 test configuration is incomplete" }, { status: 503 });
            }

            const existing = await prisma.session.findUnique({
                where: { sessionId: TF02_TEST_SESSION_ID },
                select: { id: true, userId: true, name: true, sessionId: true, status: true },
            });
            const existingFresh = await prisma.session.findUnique({
                where: { sessionId: TF02_FRESH_TEST_SESSION_ID },
                select: { id: true, userId: true, name: true, sessionId: true, status: true },
            });
            const existingSecondFresh = await prisma.session.findUnique({
                where: { sessionId: TF02_SECOND_FRESH_TEST_SESSION_ID },
                select: { id: true, userId: true, name: true, sessionId: true, status: true },
            });
            for (const candidate of [existing, existingFresh, existingSecondFresh]) {
                if (candidate && candidate.userId !== user.id) {
                    return NextResponse.json({ status: false, error: "Forbidden" }, { status: 403 });
                }
            }
            if (existingSecondFresh) {
                return NextResponse.json({
                    status: true,
                    message: "TF-02 test session already exists",
                    data: existingSecondFresh,
                });
            }

            const sessionId = existingFresh
                ? TF02_SECOND_FRESH_TEST_SESSION_ID
                : existing
                    ? TF02_FRESH_TEST_SESSION_ID
                    : TF02_TEST_SESSION_ID;
            try {
                const session = await waManager.createSession(
                    user.id,
                    "TF-02 WhatsApp test",
                    sessionId,
                );
                return NextResponse.json({
                    status: true,
                    message: sessionId === TF02_FRESH_TEST_SESSION_ID
                        ? "Fresh TF-02 test session created"
                        : sessionId === TF02_SECOND_FRESH_TEST_SESSION_ID
                            ? "Additional fresh TF-02 test session created"
                            : "TF-02 test session created",
                    data: session,
                });
            } catch (error) {
                const duplicateSession = error instanceof Error
                    && error.message === "TF02_TEST_SESSION_ALREADY_EXISTS";
                const uniqueConstraint = typeof error === "object"
                    && error !== null
                    && "code" in error
                    && error.code === "P2002";
                if (!duplicateSession && !uniqueConstraint) throw error;

                const racedSession = await prisma.session.findUnique({
                    where: { sessionId },
                    select: { id: true, userId: true, name: true, sessionId: true, status: true },
                });
                if (!racedSession) throw error;
                if (racedSession.userId !== user.id) {
                    return NextResponse.json({ status: false, error: "Forbidden" }, { status: 403 });
                }
                return NextResponse.json({
                    status: true,
                    message: "TF-02 test session already exists",
                    data: racedSession,
                });
            }
        }

        if (!name) {
            return NextResponse.json({ status: false, message: "Session name is required", error: "Session name is required" }, { status: 400 });
        }

        // Create session for the authenticated user
        const session = await waManager.createSession(user.id, name, sessionId);
        return NextResponse.json({ status: true, message: "Session created successfully", data: session });
    } catch (error) {
        if (error instanceof Error && error.message === "SESSION_AUTH_STATE_EXISTS") {
            return NextResponse.json({ status: false, error: "Session ID has existing authentication state" }, { status: 409 });
        }
        console.error("Create session error:", error);
        return NextResponse.json({ status: false, message: "Failed to create session", error: "Failed to create session" }, { status: 500 });
    }
}
