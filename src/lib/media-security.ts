import { lstat, realpath, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import path from "node:path";

export const PRIVATE_MEDIA_DIRECTORY = path.join(process.cwd(), "data", "media");
const MEDIA_URL_PREFIX = "/api/media/";

export interface MediaReference {
    filename: string;
    sessionId: string;
    keyId: string;
}

export interface MediaSession {
    id: string;
    sessionId: string;
    userId: string;
}

export interface MediaMessage {
    id: string;
    sessionId: string;
    keyId: string;
    mediaUrl: string | null;
    type: string;
    remoteJid: string;
}

export interface MediaReadUser {
    id: string;
    role: string;
    authMethod?: "session" | "apiKey";
}

export interface SafeMediaFile {
    path: string;
    size: number;
    birthtime: Date;
    mtime: Date;
}

export interface MediaFileSystem {
    realpath(filePath: string): Promise<string>;
    lstat(filePath: string): Promise<Pick<Stats, "isFile" | "isSymbolicLink">>;
    stat(filePath: string): Promise<Pick<Stats, "isFile" | "size" | "birthtime" | "mtime">>;
}

export interface MediaReadDependencies {
    findSessionByExternalId(sessionId: string): Promise<MediaSession | null>;
    findSessionByIdentifier(sessionId: string): Promise<MediaSession | null>;
    canAccessSession(userId: string, userRole: string, sessionId: string): Promise<boolean>;
    findMessageBySessionAndKey(sessionId: string, keyId: string): Promise<MediaMessage | null>;
    findMessageById(messageId: string): Promise<MediaMessage | null>;
    authorizeMessage(user: MediaReadUser, session: MediaSession, message: MediaMessage): Promise<boolean>;
    mediaRoot?: string;
    fileSystem?: MediaFileSystem;
}

export type MediaReadResult =
    | { kind: "ok"; reference: MediaReference; message: MediaMessage; file: SafeMediaFile }
    | { kind: "unauthorized" | "forbidden" | "not-found" | "invalid" };

export function parseMediaFilename(filename: string): MediaReference | null {
    if (
        !filename ||
        filename !== path.basename(filename) ||
        /[\\/:?%#\0]/.test(filename) ||
        filename.includes("..")
    ) {
        return null;
    }

    const extensionSeparator = filename.lastIndexOf(".");
    if (extensionSeparator <= 0 || extensionSeparator === filename.length - 1) return null;

    const name = filename.slice(0, extensionSeparator);
    const separator = name.lastIndexOf("-");
    if (separator <= 0 || separator === name.length - 1) return null;

    const sessionId = name.slice(0, separator);
    const keyId = name.slice(separator + 1);
    const extension = filename.slice(extensionSeparator + 1);

    if (!/^[A-Za-z0-9_-]+$/.test(sessionId) || !/^[A-Za-z0-9_-]+$/.test(keyId)) return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(extension)) return null;

    return { filename, sessionId, keyId };
}

export function mediaUrlForFilename(filename: string): string {
    return `${MEDIA_URL_PREFIX}${filename}`;
}

export function parseMediaUrl(mediaUrl: string | null): MediaReference | null {
    if (!mediaUrl || !mediaUrl.startsWith(MEDIA_URL_PREFIX)) return null;
    const filename = mediaUrl.slice(MEDIA_URL_PREFIX.length);
    if (filename.includes("/") || filename.includes("\\") || mediaUrl !== mediaUrlForFilename(filename)) {
        return null;
    }
    return parseMediaFilename(filename);
}

export function isMediaBoundToMessage(
    session: MediaSession,
    message: MediaMessage | null,
    reference: MediaReference
): message is MediaMessage {
    return Boolean(
        message &&
        message.sessionId === session.id &&
        reference.sessionId === session.sessionId &&
        message.keyId === reference.keyId &&
        message.mediaUrl === mediaUrlForFilename(reference.filename)
    );
}

function isMissingFile(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isWithinDirectory(directory: string, candidate: string): boolean {
    const relative = path.relative(directory, candidate);
    return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function resolvePrivateMediaFile(
    filename: string,
    mediaRoot = PRIVATE_MEDIA_DIRECTORY,
    fileSystem: MediaFileSystem = { realpath, lstat, stat }
): Promise<{ kind: "ok"; file: SafeMediaFile } | { kind: "not-found" | "invalid" }> {
    if (!parseMediaFilename(filename)) return { kind: "invalid" };

    let canonicalRoot: string;
    try {
        canonicalRoot = await fileSystem.realpath(mediaRoot);
    } catch (error) {
        if (isMissingFile(error)) return { kind: "not-found" };
        throw error;
    }

    const candidatePath = path.join(canonicalRoot, filename);
    if (path.dirname(candidatePath) !== canonicalRoot || path.basename(candidatePath) !== filename) {
        return { kind: "invalid" };
    }

    let candidateStat: Pick<Stats, "isFile" | "isSymbolicLink">;
    try {
        candidateStat = await fileSystem.lstat(candidatePath);
    } catch (error) {
        if (isMissingFile(error)) return { kind: "not-found" };
        throw error;
    }
    if (candidateStat.isSymbolicLink() || !candidateStat.isFile()) return { kind: "invalid" };

    let canonicalFile: string;
    try {
        canonicalFile = await fileSystem.realpath(candidatePath);
    } catch (error) {
        if (isMissingFile(error)) return { kind: "not-found" };
        throw error;
    }
    if (!isWithinDirectory(canonicalRoot, canonicalFile)) return { kind: "invalid" };

    const fileStat = await fileSystem.stat(canonicalFile);
    if (!fileStat.isFile()) return { kind: "invalid" };

    return {
        kind: "ok",
        file: {
            path: canonicalFile,
            size: fileStat.size,
            birthtime: fileStat.birthtime,
            mtime: fileStat.mtime,
        },
    };
}

async function resolveLinkedMedia(
    user: MediaReadUser,
    session: MediaSession,
    message: MediaMessage | null,
    reference: MediaReference,
    dependencies: MediaReadDependencies
): Promise<MediaReadResult> {
    if (!isMediaBoundToMessage(session, message, reference)) return { kind: "not-found" };
    if (!await dependencies.authorizeMessage(user, session, message)) return { kind: "forbidden" };

    const resolved = await resolvePrivateMediaFile(
        reference.filename,
        dependencies.mediaRoot,
        dependencies.fileSystem
    );
    if (resolved.kind !== "ok") return { kind: resolved.kind };

    return { kind: "ok", reference, message, file: resolved.file };
}

export async function resolveMediaByFilename(
    user: MediaReadUser | null,
    filename: string,
    dependencies: MediaReadDependencies
): Promise<MediaReadResult> {
    if (!user) return { kind: "unauthorized" };

    const reference = parseMediaFilename(filename);
    if (!reference) return { kind: "invalid" };

    const session = await dependencies.findSessionByExternalId(reference.sessionId);
    if (!session) return { kind: "not-found" };
    if (!await dependencies.canAccessSession(user.id, user.role, session.id)) return { kind: "forbidden" };

    const message = await dependencies.findMessageBySessionAndKey(session.id, reference.keyId);
    return resolveLinkedMedia(user, session, message, reference, dependencies);
}

export async function resolveMediaByMessage(
    user: MediaReadUser | null,
    requestedSessionId: string,
    messageId: string,
    dependencies: MediaReadDependencies
): Promise<MediaReadResult> {
    if (!user) return { kind: "unauthorized" };

    const session = await dependencies.findSessionByIdentifier(requestedSessionId);
    if (!session) return { kind: "not-found" };
    if (!await dependencies.canAccessSession(user.id, user.role, session.id)) return { kind: "forbidden" };

    const message = await dependencies.findMessageById(messageId);
    if (!message || message.sessionId !== session.id) return { kind: "forbidden" };

    const reference = parseMediaUrl(message.mediaUrl);
    if (!reference) return { kind: "not-found" };

    return resolveLinkedMedia(user, session, message, reference, dependencies);
}

export function mediaContentType(filename: string): string {
    const contentTypes: Record<string, string> = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".mp4": "video/mp4",
        ".avi": "video/x-msvideo",
        ".mkv": "video/x-matroska",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".ogg": "audio/ogg",
        ".opus": "audio/opus",
        ".m4a": "audio/mp4",
        ".pdf": "application/pdf",
        ".bin": "application/octet-stream",
    };

    return contentTypes[path.extname(filename).toLowerCase()] || "application/octet-stream";
}
