import { prisma } from "@/lib/prisma";
import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { ChatService } from "@/modules/whatsapp/chat.service";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { isControlledTestMode } from "@/lib/runtime-mode";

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
        if (isControlledTestMode()) {
            return NextResponse.json({ status: false, message: "Unavailable in controlled mode" }, { status: 403 });
        }

        // Check if user can access this session
        const canAccess = await canAccessSession(user.id, user.role, sessionId);
        if (!canAccess) {
            return NextResponse.json({ status: false, message: "Forbidden - Cannot access this session", error: "Forbidden" }, { status: 403 });
        }

        // Get the database Session ID (cuid) from the sessionId string
        const session = await prisma.session.findUnique({
            where: { sessionId },
            select: { id: true }
        });

        if (!session) {
            return NextResponse.json({ status: false, message: "Session not found", error: 'Session not found' }, { status: 404 });
        }

        const dbSessionId = session.id;

        // Fetch chats using the new ChatService
        const visibility = user.authMethod === "apiKey" && await isSessionOwner(user.id, user.role, sessionId)
            ? { ok: true as const, value: { all: true as const } }
            : await attendanceService.listVisibleConversations({ userId: user.id, authMethod: user.authMethod }, sessionId);
        if (!visibility.ok) return NextResponse.json({ status: false, message: "Forbidden" }, { status: 403 });
        const chatList = await ChatService.getChatsList(session.id, undefined, undefined, undefined, visibility.value.all ? undefined : visibility.value.jids);

        return NextResponse.json({ status: true, message: "Chats fetched successfully", data: chatList });
    } catch (error) {
        console.error("Chat API error:", error);
        return NextResponse.json({ status: false, message: "Failed to fetch chats", error: 'Failed to fetch chats' }, { status: 500 });
    }
}
