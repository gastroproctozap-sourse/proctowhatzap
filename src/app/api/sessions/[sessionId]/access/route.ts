import { NextResponse, NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthenticatedUser, isSessionOwner } from "@/lib/api-auth";
import { z } from "zod";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { emitAttendanceUpdate } from "@/lib/attendance-socket";
import { revokeUserAttendanceRooms } from "@/server/socket";
import { isControlledTestMode, isControlledWhatsAppTestSession } from "@/lib/runtime-mode";
import { findAppUserByEmail } from "@/lib/users-store";

const TF02_ALLOWED_HANDLERS = new Set([
    "tf01a.staff-a@example.test",
    "tf01a.staff-b@example.test",
]);

const grantAccessSchema = z.object({
    email: z.string().email("Valid email is required"),
    canHandle: z.boolean().default(false),
});

const revokeAccessSchema = z.object({
    userId: z.string().min(1, "User ID is required"),
});

const updateAccessSchema = z.object({
    userId: z.string().min(1, "User ID is required"),
    canHandle: z.boolean(),
});

// GET: List all users who have access to this session
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized" }, { status: 401 });
        }

        const { sessionId } = await params;

        // Only session owner or SUPERADMIN can view access list
        const isOwner = await isSessionOwner(user.id, user.role, sessionId);
        if (!isOwner) {
            return NextResponse.json({ status: false, message: "Forbidden - Only session owner can manage access" }, { status: 403 });
        }

        // Resolve sessionId slug to DB id
        const dbSession = await prisma.session.findFirst({
            where: {
                OR: [{ id: sessionId }, { sessionId: sessionId }]
            },
            select: { id: true, sessionId: true, name: true, userId: true }
        });

        if (!dbSession) {
            return NextResponse.json({ status: false, message: "Session not found" }, { status: 404 });
        }

        const accessList = await prisma.sessionAccess.findMany({
            where: { sessionId: dbSession.id },
            include: {
                user: {
                    select: { id: true, name: true, email: true, role: true }
                }
            },
            orderBy: { createdAt: "desc" }
        });

        return NextResponse.json({
            status: true,
            message: "Access list retrieved successfully",
            data: accessList
        });
    } catch (error) {
        console.error("Get session access error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error" }, { status: 500 });
    }
}

// POST: Grant access to another user by email
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized" }, { status: 401 });
        }

        const { sessionId } = await params;
        if (isControlledTestMode() && !isControlledWhatsAppTestSession(sessionId)) {
            return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
        }

        // Only session owner or SUPERADMIN can grant access
        const isOwner = await isSessionOwner(user.id, user.role, sessionId);
        if (!isOwner) {
            return NextResponse.json({ status: false, message: "Forbidden - Only session owner can manage access" }, { status: 403 });
        }

        const body = await request.json();
        const parseResult = grantAccessSchema.safeParse(body);
        if (!parseResult.success) {
            return NextResponse.json({ status: false, message: "Validation error", error: parseResult.error.flatten() }, { status: 400 });
        }

        const email = parseResult.data.email.toLowerCase();
        const { canHandle } = parseResult.data;
        if (
            isControlledTestMode()
            && (!canHandle || !TF02_ALLOWED_HANDLERS.has(email))
        ) {
            return NextResponse.json({ status: false, error: "TF02_TEST_ACCESS_SCOPE" }, { status: 403 });
        }

        // Resolve session
        const dbSession = await prisma.session.findFirst({
            where: {
                OR: [{ id: sessionId }, { sessionId: sessionId }]
            },
            select: { id: true, sessionId: true, userId: true, name: true }
        });

        if (!dbSession) {
            return NextResponse.json({ status: false, message: "Session not found" }, { status: 404 });
        }
        if (isControlledTestMode()) {
            const existingCount = await prisma.sessionAccess.count({
                where: { sessionId: dbSession.id },
            });
            if (existingCount >= TF02_ALLOWED_HANDLERS.size) {
                return NextResponse.json({ status: false, error: "TF02_TEST_ACCESS_LIMIT" }, { status: 409 });
            }
        }

        // Find target user
        const targetUser = await findAppUserByEmail(email);

        if (!targetUser) {
            return NextResponse.json({ status: false, message: "User not found with that email" }, { status: 404 });
        }
        if (isControlledTestMode() && targetUser.role !== "STAFF") {
            return NextResponse.json({ status: false, error: "TF02_TEST_ACCESS_SCOPE" }, { status: 400 });
        }

        // Prevent granting access to session owner (they already have full access)
        if (targetUser.id === dbSession.userId) {
            return NextResponse.json({ status: false, message: "Cannot grant access to the session owner" }, { status: 400 });
        }

        // Prevent granting access to SUPERADMIN (they already have full access)
        if (targetUser.role === "SUPERADMIN") {
            return NextResponse.json({ status: false, message: "SUPERADMIN already has access to all sessions" }, { status: 400 });
        }

        // Check if access already exists
        const existing = await prisma.sessionAccess.findUnique({
            where: {
                sessionId_userId: {
                    sessionId: dbSession.id,
                    userId: targetUser.id
                }
            }
        });

        if (existing) {
            return NextResponse.json({ status: false, message: "User already has access to this session" }, { status: 409 });
        }

        // Create access
        const access = await prisma.sessionAccess.create({
            data: {
                sessionId: dbSession.id,
                userId: targetUser.id,
                canHandle
            },
            include: {
                user: {
                    select: { id: true, name: true, email: true, role: true }
                }
            }
        });
        const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
        emitAttendanceUpdate(io, dbSession.sessionId, { type: "access" }, [targetUser.id]);

        return NextResponse.json({
            status: true,
            message: `Access granted to ${targetUser.email}`,
            data: access
        }, { status: 201 });

    } catch (error) {
        console.error("Grant session access error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error" }, { status: 500 });
    }
}

// PATCH: Update whether an existing session member can handle conversations
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized" }, { status: 401 });
        }

        const { sessionId } = await params;
        if (isControlledTestMode()) {
            return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
        }
        if (!(await isSessionOwner(user.id, user.role, sessionId))) {
            return NextResponse.json({ status: false, message: "Forbidden - Only session owner can manage access" }, { status: 403 });
        }

        const parsed = updateAccessSchema.safeParse(await request.json());
        if (!parsed.success) {
            return NextResponse.json({ status: false, message: "Validation error", error: parsed.error.flatten() }, { status: 400 });
        }

        const dbSession = await prisma.session.findFirst({
            where: { OR: [{ id: sessionId }, { sessionId }] },
            select: { id: true, sessionId: true },
        });
        if (!dbSession) {
            return NextResponse.json({ status: false, message: "Session not found" }, { status: 404 });
        }

        const result = await attendanceService.updateSessionAccessCanHandle(
            { userId: user.id, authMethod: user.authMethod },
            dbSession.sessionId,
            parsed.data.userId,
            parsed.data.canHandle,
        );
        if (!result.ok) {
            if (result.error === "ASSIGNED_USER_MUST_BE_TRANSFERRED") {
                return NextResponse.json({ status: false, message: "Transfer assigned attendances before disabling handling" }, { status: 409 });
            }
            if (result.error === "NOT_FOUND") {
                return NextResponse.json({ status: false, message: "Access record not found" }, { status: 404 });
            }
            return NextResponse.json({ status: false, message: "Access could not be updated" }, { status: 403 });
        }

        const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
        if (!parsed.data.canHandle) {
            await revokeUserAttendanceRooms(io, parsed.data.userId, dbSession.sessionId);
        }
        emitAttendanceUpdate(io, dbSession.sessionId, { type: "access" }, [parsed.data.userId]);
        return NextResponse.json({ status: true, message: "Access updated successfully" });
    } catch (error) {
        console.error("Update session access error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error" }, { status: 500 });
    }
}

// DELETE: Revoke access from a user
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        if (!user) {
            return NextResponse.json({ status: false, message: "Unauthorized" }, { status: 401 });
        }

        const { sessionId } = await params;
        if (isControlledTestMode()) {
            return NextResponse.json({ status: false, error: "CONTROLLED_TEST_MODE" }, { status: 503 });
        }

        // Only session owner or SUPERADMIN can revoke access
        const isOwner = await isSessionOwner(user.id, user.role, sessionId);
        if (!isOwner) {
            return NextResponse.json({ status: false, message: "Forbidden - Only session owner can manage access" }, { status: 403 });
        }

        const body = await request.json();
        const parseResult = revokeAccessSchema.safeParse(body);
        if (!parseResult.success) {
            return NextResponse.json({ status: false, message: "Validation error", error: parseResult.error.flatten() }, { status: 400 });
        }

        const { userId: targetUserId } = parseResult.data;

        // Resolve session
        const dbSession = await prisma.session.findFirst({
            where: {
                OR: [{ id: sessionId }, { sessionId: sessionId }]
            },
            select: { sessionId: true }
        });

        if (!dbSession) {
            return NextResponse.json({ status: false, message: "Session not found" }, { status: 404 });
        }

        const result = await attendanceService.revokeSessionAccess(
            { userId: user.id, authMethod: user.authMethod },
            dbSession.sessionId,
            targetUserId
        );
        if (!result.ok) {
            if (result.error === "ASSIGNED_USER_MUST_BE_TRANSFERRED") {
                return NextResponse.json({ status: false, message: "Transfer assigned attendances before revoking access" }, { status: 409 });
            }
            if (result.error === "NOT_FOUND") {
                return NextResponse.json({ status: false, message: "Access record not found" }, { status: 404 });
            }
            return NextResponse.json({ status: false, message: "Access could not be revoked" }, { status: 403 });
        }

        const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
        await revokeUserAttendanceRooms(io, targetUserId, dbSession.sessionId);
        emitAttendanceUpdate(io, dbSession.sessionId, { type: "access" }, [targetUserId]);

        return NextResponse.json({
            status: true,
            message: "Access revoked successfully",
            data: null
        });

    } catch (error) {
        console.error("Revoke session access error:", error);
        return NextResponse.json({ status: false, message: "Internal Server Error" }, { status: 500 });
    }
}
