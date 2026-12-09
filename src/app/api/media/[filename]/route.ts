import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { getAuthenticatedUser, canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import {
    mediaContentType,
    PRIVATE_MEDIA_DIRECTORY,
    resolveMediaByFilename,
} from "@/lib/media-security";

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ filename: string }> }
) {
    try {
        const user = await getAuthenticatedUser(request);
        const { filename } = await params;
        const result = await resolveMediaByFilename(user, filename, {
            findSessionByExternalId: sessionId => prisma.session.findUnique({
                where: { sessionId },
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
            findMessageBySessionAndKey: (sessionId, keyId) => prisma.message.findUnique({
                where: { sessionId_keyId: { sessionId, keyId } },
                select: { id: true, sessionId: true, keyId: true, mediaUrl: true, type: true, remoteJid: true },
            }),
            findMessageById: messageId => prisma.message.findUnique({
                where: { id: messageId },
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
                    attendance.value.state === "HUMAN_ACTIVE" &&
                    attendance.value.assignedUserId === authenticatedUser.id;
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
            status: 200,
            headers: {
                "Content-Type": mediaContentType(result.reference.filename),
                "Content-Disposition": `inline; filename="${result.reference.filename}"`,
                "Cache-Control": "private, max-age=3600",
                "X-Content-Type-Options": "nosniff",
            },
        });
    } catch (error) {
        console.error("Media serve error:", error);
        return NextResponse.json(
            { status: false, message: "Failed to serve media", error: "Failed to serve media" },
            { status: 500 }
        );
    }
}
