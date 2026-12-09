import { NextResponse, NextRequest } from "next/server";
import { getAuthenticatedUser, canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { readFile } from "node:fs/promises";
import {
    mediaContentType,
    PRIVATE_MEDIA_DIRECTORY,
    resolveMediaByMessage,
} from "@/lib/media-security";

// GET: Download media from message
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ sessionId: string; messageId: string }> }
) {
    try {
        const { sessionId, messageId } = await params;
        const user = await getAuthenticatedUser(request);
        const result = await resolveMediaByMessage(user, sessionId, messageId, {
            findSessionByExternalId: externalSessionId => prisma.session.findUnique({
                where: { sessionId: externalSessionId },
                select: { id: true, sessionId: true, userId: true },
            }),
            findSessionByIdentifier: async identifier => {
                const byId = await prisma.session.findUnique({
                    where: { id: identifier },
                    select: { id: true, sessionId: true, userId: true },
                });
                if (byId) return byId;
                return prisma.session.findUnique({
                    where: { sessionId: identifier },
                    select: { id: true, sessionId: true, userId: true },
                });
            },
            canAccessSession,
            findMessageBySessionAndKey: (dbSessionId, keyId) => prisma.message.findUnique({
                where: { sessionId_keyId: { sessionId: dbSessionId, keyId } },
                select: { id: true, sessionId: true, keyId: true, mediaUrl: true, type: true, remoteJid: true },
            }),
            findMessageById: id => prisma.message.findUnique({
                where: { id },
                select: { id: true, sessionId: true, keyId: true, mediaUrl: true, type: true, remoteJid: true },
            }),
            authorizeMessage: async (authenticatedUser, mediaSession, mediaMessage) => {
                if (await isSessionOwner(authenticatedUser.id, authenticatedUser.role, mediaSession.id)) {
                    return true;
                }
                if (authenticatedUser.authMethod !== "session") return false;
                const attendance = await attendanceService.getAttendance(
                    { userId: authenticatedUser.id, authMethod: "session" },
                    mediaSession.sessionId,
                    mediaMessage.remoteJid,
                );
                return attendance.ok &&
                    (attendance.value.state !== "HUMAN_ACTIVE" ||
                        attendance.value.assignedUserId === authenticatedUser.id);
            },
            mediaRoot: PRIVATE_MEDIA_DIRECTORY,
        });

        if (result.kind !== "ok") {
            const status = result.kind === "unauthorized" ? 401
                : result.kind === "forbidden" ? 403
                    : result.kind === "invalid" ? 400 : 404;
            const message = result.kind === "unauthorized" ? "Unauthorized"
                : result.kind === "forbidden" ? "Forbidden"
                    : result.kind === "invalid" ? "Invalid media reference" : "Media not found";
            return NextResponse.json({ status: false, message, error: message }, { status });
        }

        const fileBuffer = await readFile(result.file.path);

        return new NextResponse(fileBuffer, {
            headers: {
                "Content-Type": mediaContentType(result.reference.filename),
                "Content-Disposition": `attachment; filename="${result.reference.filename}"`,
                "X-Content-Type-Options": "nosniff",
            },
        });
    } catch (error) {
        console.error("Download media error:", error);
        return NextResponse.json({ status: false, message: "Failed to download media", error: "Failed to download media" }, { status: 500 });
    }
}
