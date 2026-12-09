import { NextRequest, NextResponse } from "next/server";
import { readdir, unlink } from "fs/promises";
import { existsSync } from "fs";
import { getAuthenticatedUser, canDeleteSession } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import {
    isMediaBoundToMessage,
    mediaUrlForFilename,
    parseMediaFilename,
    PRIVATE_MEDIA_DIRECTORY,
    resolvePrivateMediaFile,
} from "@/lib/media-security";

/**
 * GET /api/media — List media files with full hierarchy: User > Session > Sender
 */
export async function GET(request: NextRequest) {
    const user = await getAuthenticatedUser(request);
    if (!user) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
    }

    try {
        if (!existsSync(PRIVATE_MEDIA_DIRECTORY)) {
            return NextResponse.json({ status: true, message: "No media directory", data: { files: [], totalSize: 0, totalCount: 0 } });
        }

        const isSuperAdmin = user.role === "SUPERADMIN";

        const sessions = await prisma.session.findMany({
            where: isSuperAdmin ? undefined : { userId: user.id },
            include: { user: { select: { id: true, name: true, email: true } } },
            orderBy: { createdAt: "desc" },
        });

        // Map sessionId -> session with owner
        const sessionMap = new Map(sessions.map(s => [s.sessionId, {
            name: s.name,
            ownerName: s.user.name || s.user.email,
            ownerId: s.user.id,
            dbId: s.id,
        }]));

        const filenames = (await readdir(PRIVATE_MEDIA_DIRECTORY)).filter(n => n !== ".gitkeep");

        // Only list files tied to an accessible session and persisted message.
        const ownedFiles: { name: string; parsed: NonNullable<ReturnType<typeof parseMediaFilename>> }[] = [];
        for (const name of filenames) {
            const parsed = parseMediaFilename(name);
            if (parsed && sessionMap.has(parsed.sessionId)) ownedFiles.push({ name, parsed });
        }

        const keyIds = [...new Set(ownedFiles.map(file => file.parsed.keyId))];
        const dbSessionIds = [...new Set([...sessionMap.values()].map(session => session.dbId))];
        const messages = keyIds.length > 0 && dbSessionIds.length > 0
            ? await prisma.message.findMany({
                where: { sessionId: { in: dbSessionIds }, keyId: { in: keyIds } },
                select: {
                    id: true,
                    sessionId: true,
                    keyId: true,
                    mediaUrl: true,
                    type: true,
                    remoteJid: true,
                    senderJid: true,
                    pushName: true,
                    fromMe: true,
                    session: { select: { id: true, sessionId: true } },
                },
            })
            : [];
        const messageMap = new Map(messages.map(m => [`${m.session.sessionId}\0${m.keyId}`, m]));

        const files = (await Promise.all(ownedFiles.map(async ({ name, parsed }) => {
            const session = sessionMap.get(parsed.sessionId);
            const msgInfo = messageMap.get(`${parsed.sessionId}\0${parsed.keyId}`);
            if (!session || !msgInfo || msgInfo.mediaUrl !== mediaUrlForFilename(name)) return null;

            const safeFile = await resolvePrivateMediaFile(name, PRIVATE_MEDIA_DIRECTORY);
            if (safeFile.kind !== "ok") return null;

            const type = msgInfo.type === "IMAGE" || msgInfo.type === "STICKER" ? "image"
                : msgInfo.type === "VIDEO" ? "video"
                    : msgInfo.type === "AUDIO" ? "audio" : "document";

            const from = msgInfo.fromMe ? "Me" : msgInfo.senderJid || msgInfo.remoteJid || "Unknown";

            return {
                name,
                size: safeFile.file.size,
                type,
                ext: name.slice(name.lastIndexOf(".")).toLowerCase(),
                sessionId: parsed.sessionId,
                sessionName: session.name,
                ownerName: session.ownerName,
                ownerId: session.ownerId,
                from,
                fromName: msgInfo.pushName,
                fromMe: msgInfo.fromMe,
                createdAt: safeFile.file.birthtime.toISOString(),
                modifiedAt: safeFile.file.mtime.toISOString(),
                url: `/api/media/${encodeURIComponent(name)}`,
            };
        }))).filter((file): file is NonNullable<typeof file> => file !== null);

        files.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

        const totalSize = files.reduce((sum, f) => sum + f.size, 0);

        return NextResponse.json({
            status: true,
            message: "Media files fetched successfully",
            data: {
                files,
                totalSize,
                totalCount: files.length,
            }
        });
    } catch (error: unknown) {
        console.error("Media list error:", error);
        return NextResponse.json({ status: false, message: "Failed to list media", error: "Failed to list media" }, { status: 500 });
    }
}

/**
 * DELETE /api/media — Delete selected media files (only user's own sessions)
 * Body: { filenames: string[] }
 */
export async function DELETE(request: NextRequest) {
    const user = await getAuthenticatedUser(request);
    if (!user) {
        return NextResponse.json({ status: false, message: "Unauthorized", error: "Unauthorized" }, { status: 401 });
    }

    try {
        const body = await request.json();
        const { filenames } = body;

        if (!Array.isArray(filenames) || filenames.length === 0) {
            return NextResponse.json({ status: false, message: "Invalid payload", error: "filenames array is required" }, { status: 400 });
        }

        let deleted = 0;
        let failed = 0;
        const errors: string[] = [];

        for (const filename of filenames) {
            if (typeof filename !== "string") {
                errors.push("Invalid filename");
                failed++;
                continue;
            }

            const parsed = parseMediaFilename(filename);
            if (!parsed) {
                errors.push("Invalid filename");
                failed++;
                continue;
            }

            const session = await prisma.session.findUnique({
                where: { sessionId: parsed.sessionId },
                select: { id: true, sessionId: true, userId: true },
            });
            if (!session || !canDeleteSession(user.id, user.role, session.userId)) {
                errors.push(`Forbidden: ${filename}`);
                failed++;
                continue;
            }

            const message = await prisma.message.findUnique({
                where: { sessionId_keyId: { sessionId: session.id, keyId: parsed.keyId } },
                select: { id: true, sessionId: true, keyId: true, mediaUrl: true, type: true, remoteJid: true },
            });
            if (!isMediaBoundToMessage(session, message, parsed)) {
                errors.push(`Forbidden: ${filename}`);
                failed++;
                continue;
            }

            const safeFile = await resolvePrivateMediaFile(filename, PRIVATE_MEDIA_DIRECTORY);
            if (safeFile.kind !== "ok") {
                errors.push(`Not found: ${filename}`);
                failed++;
                continue;
            }

            try {
                await unlink(safeFile.file.path);
                deleted++;
            } catch {
                errors.push(`Failed to delete: ${filename}`);
                failed++;
            }
        }

        return NextResponse.json({ status: true, message: "Media files processed", data: { deleted, failed, errors } });
    } catch (error: unknown) {
        console.error("Media delete error:", error);
        return NextResponse.json({ status: false, message: "Failed to delete media", error: "Failed to delete media" }, { status: 500 });
    }
}
