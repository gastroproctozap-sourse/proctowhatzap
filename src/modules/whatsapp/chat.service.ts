import type { Prisma } from "@prisma/client";
import type { AnyMessageContent, WAMediaUpload, WAMessage } from "@whiskeysockets/baileys";
import { prisma } from "@/lib/prisma";
import { normalizeJid } from "@/lib/jid-utils";
import { waManager } from "@/modules/whatsapp/manager";
import { onMessageSent } from "@/lib/webhook";
import Sticker from "wa-sticker-formatter";
import {
    assertControlledWhatsAppTestRecipient,
    assertOperationalMode,
    isControlledWhatsAppTestSession,
    isIsolatedDevMode,
    assertIsolatedDevContent,
} from "@/lib/runtime-mode";

export type ChatListItem = {
    jid: string;
    name: string | null;
    notify: string | null;
    profilePic: string | null;
    lastMessage: {
        content: string | null;
        timestamp: string;
        type: string;
    };
};

type ChatMessagePayload = AnyMessageContent & {
    text?: string;
    image?: WAMediaUpload;
    video?: WAMediaUpload;
    audio?: WAMediaUpload;
    document?: WAMediaUpload;
    sticker?: WAMediaUpload;
    caption?: string;
    mimetype?: string;
    ptt?: boolean;
    fileName?: string;
    mentions?: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function getMediaUrl(value: unknown): string | URL | undefined {
    if (typeof value === "string") return value;
    if (!isRecord(value) || !("url" in value)) return undefined;
    return typeof value.url === "string" || value.url instanceof URL ? value.url : undefined;
}

function getStringProperty(value: unknown, key: string): string | undefined {
    if (!isRecord(value)) return undefined;
    const property = value[key];
    return typeof property === "string" ? property : undefined;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class ChatService {
    /**
     * Get active chats list for a session with last message preview.
     * Cursor-based pagination — `before` is ISO timestamp of last seen chat.
     * Returns chats with last message timestamp < before (older).
     */
    static async getChatsList(
        dbSessionId: string,
        limit = 50,
        before?: string,
        search?: string,
        allowedJids?: string[],
        exactJidsOnly = false
    ) {
        if (allowedJids && allowedJids.length === 0) return [];
        // 1. Get latest message per remoteJid with cursor pagination
        // Uses m1.timestamp < before (when provided) to load older chats
        // Build params: [dbSessionId, dbSessionId, (before?), limit]
        const qParams: Array<string | Date | number> = [dbSessionId];
        if (allowedJids && exactJidsOnly) qParams.push(...allowedJids);
        qParams.push(dbSessionId);
        if (allowedJids) qParams.push(...allowedJids);
        if (before) qParams.push(new Date(before));
        qParams.push(limit);

        const rawLastMessages = await prisma.$queryRawUnsafe<Array<{
            remoteJid: string;
            content: string | null;
            timestamp: Date;
            type: string;
        }>>(`
            SELECT m1.remoteJid, m1.content, m1.timestamp, m1.type
            FROM \`message\` m1
            INNER JOIN (
                SELECT remoteJid, MAX(timestamp) as max_ts
                FROM \`message\`
                WHERE sessionId = ?
                ${allowedJids && exactJidsOnly ? `AND BINARY remoteJid IN (${allowedJids.map(() => "?").join(",")})` : ""}
                GROUP BY remoteJid
            ) m2 ON m1.remoteJid = m2.remoteJid AND m1.timestamp = m2.max_ts
            WHERE m1.sessionId = ?
            ${allowedJids ? `AND ${exactJidsOnly ? "BINARY " : ""}m1.remoteJid IN (${allowedJids.map(() => "?").join(",")})` : ""}
            ${before ? 'AND m1.timestamp < ?' : ''}
            ORDER BY m1.timestamp DESC
            LIMIT ?
        `, ...qParams);

        // Fast return if no messages
        if (rawLastMessages.length === 0) return [];

        // 2. Batch fetch contacts & groups ONLY for JIDs that have messages
        const jids = rawLastMessages.map(m => m.remoteJid);
        const [contacts, groups] = await Promise.all([
            prisma.contact.findMany({
                where: { sessionId: dbSessionId, jid: { in: jids } },
                select: { jid: true, name: true, notify: true, profilePic: true }
            }),
            prisma.group.findMany({
                where: { sessionId: dbSessionId, jid: { in: jids } },
                select: { jid: true, subject: true }
            })
        ]);

        // Build lookup map
        const infoMap = new Map<string, { name: string | null; notify: string | null; profilePic: string | null }>();
        contacts.forEach(c => infoMap.set(c.jid, { name: c.name, notify: c.notify, profilePic: c.profilePic }));
        groups.forEach(g => infoMap.set(g.jid, { name: g.subject, notify: g.subject, profilePic: null }));

        // 3. Build result array (already sorted by SQL DESC)
        const result: ChatListItem[] = [];
        const seenJids = new Set<string>();
        for (const msg of rawLastMessages) {
            if (seenJids.has(msg.remoteJid)) continue;
            seenJids.add(msg.remoteJid);

            const info = infoMap.get(msg.remoteJid);
            result.push({
                jid: msg.remoteJid,
                name: info?.name || null,
                notify: info?.notify || null,
                profilePic: info?.profilePic || null,
                lastMessage: {
                    content: msg.content,
                    timestamp: msg.timestamp instanceof Date
                        ? msg.timestamp.toISOString()
                        : String(msg.timestamp),
                    type: msg.type
                }
            });
        }

        // 4. Apply in-memory search filter if needed
        if (search && search.trim()) {
            const q = search.toLowerCase();
            return result.filter(c =>
                (c.name || '').toLowerCase().includes(q) ||
                (c.notify || '').toLowerCase().includes(q) ||
                c.jid.toLowerCase().includes(q)
            );
        }

        return result;
    }

    /**
     * Get messages for a specific chat with cursor pagination (infinite scroll).
     * @param before ISO timestamp — load messages older than this
     * @param limit max messages to return
     */
    static async getMessages(
        dbSessionId: string,
        jid: string,
        limit = 50,
        before?: string,
        exactJidOnly = false
    ) {
        const normalizedJid = normalizeJid(jid);

        // Find contact variations (LID, alt JIDs)
        const contact = exactJidOnly ? null : await prisma.contact.findFirst({
            where: {
                sessionId: dbSessionId,
                OR: [{ jid }, { lid: jid }, { remoteJidAlt: jid }, { jid: normalizedJid }]
            },
            select: { jid: true, lid: true, remoteJidAlt: true }
        });

        const queryJids = new Set(exactJidOnly ? [jid] : [jid, normalizedJid]);
        if (contact) {
            if (contact.jid) queryJids.add(contact.jid);
            if (contact.lid) queryJids.add(contact.lid);
            if (contact.remoteJidAlt) queryJids.add(contact.remoteJidAlt);
        }

        const where: Prisma.MessageWhereInput = {
            sessionId: dbSessionId,
            remoteJid: { in: Array.from(queryJids) }
        };

        // Cursor-based: load older messages before this timestamp
        if (before) {
            where.timestamp = { lt: new Date(before) };
        }

        if (exactJidOnly) {
            const exactIds = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
                `SELECT id FROM \`message\`
                 WHERE sessionId = ? AND BINARY remoteJid = BINARY ?
                 ${before ? "AND timestamp < ?" : ""}
                 ORDER BY timestamp DESC LIMIT ?`,
                ...[dbSessionId, jid, ...(before ? [new Date(before)] : []), limit + 1],
            );
            where.id = { in: exactIds.map(message => message.id) };
        }
        let messages = await prisma.message.findMany({
            where,
            orderBy: { timestamp: 'desc' },
            take: limit + 1 // fetch 1 extra to know if there's more
        });
        if (exactJidOnly) messages = messages.filter(message => message.remoteJid === jid);

        const hasMore = messages.length > limit;
        if (hasMore) messages.pop();

        // Fetch quoted messages
        const quoteIds = messages.map(m => m.quoteId).filter((id): id is string => !!id);
        const quotedMessagesMap = new Map<string, { content: string | null; fromMe: boolean; senderJid: string | null; pushName: string | null }>();
        if (quoteIds.length > 0) {
            try {
                const quotedMsgs = await prisma.message.findMany({
                    where: {
                        sessionId: dbSessionId,
                        keyId: { in: quoteIds },
                        ...(exactJidOnly ? { remoteJid: jid } : {}),
                    },
                    select: { keyId: true, remoteJid: true, content: true, fromMe: true, senderJid: true, pushName: true }
                });
                quotedMsgs.forEach(qm => {
                    if (exactJidOnly && qm.remoteJid !== jid) return;
                    quotedMessagesMap.set(qm.keyId, {
                        content: qm.content,
                        fromMe: qm.fromMe,
                        senderJid: qm.senderJid,
                        pushName: qm.pushName
                    });
                });
            } catch (e) {
                console.error("Failed to batch load quoted messages:", e);
            }
        }

        const messagesWithQuote = messages.map(m => {
            const quoted = m.quoteId ? quotedMessagesMap.get(m.quoteId) : undefined;
            return {
                ...m,
                quoted: quoted ? {
                    keyId: m.quoteId,
                    content: quoted.content,
                    fromMe: quoted.fromMe,
                    senderJid: quoted.senderJid,
                    pushName: quoted.pushName
                } : null
            };
        });

        // Return chronological order (oldest first)
        return {
            messages: messagesWithQuote.reverse(),
            hasMore
        };
    }

    static async sendTextMessage(sessionId: string, jid: string, messagePayload: AnyMessageContent, mentions?: string[], quotedMessageId?: string) {
        assertOperationalMode("manual-text-send", sessionId);
        const controlledWhatsAppTest = isControlledWhatsAppTestSession(sessionId);
        if (controlledWhatsAppTest) {
            assertControlledWhatsAppTestRecipient(sessionId, jid);
            if (
                typeof messagePayload !== "object"
                || messagePayload === null
                || !("text" in messagePayload)
                || typeof messagePayload.text !== "string"
                || Object.keys(messagePayload).some(key => key !== "text")
                || (mentions?.length ?? 0) > 0
            ) {
                throw new Error("TF02_TEST_TEXT_ONLY");
            }
        }
        const instance = waManager.getInstance(sessionId);
        if (!instance || !instance.socket) {
            throw new Error("WhatsApp session is disconnected or not found");
        }
        if (isIsolatedDevMode()) {
            if (quotedMessageId || (mentions?.length ?? 0) > 0) throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
            assertIsolatedDevContent(jid, messagePayload, undefined,
                instance.status === "CONNECTED" && !instance.isStopped, instance.socket.user?.id);
        }

        // Handle quoted/reply message
        let quotedOption: WAMessage | undefined;
        if (quotedMessageId) {
            try {
                const dbSession = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
                if (dbSession) {
                    const quotedMsg = await prisma.message.findFirst({
                        where: { sessionId: dbSession.id, keyId: quotedMessageId },
                        select: { keyId: true, remoteJid: true, fromMe: true, content: true, senderJid: true }
                    });
                    if (quotedMsg && (!controlledWhatsAppTest || quotedMsg.remoteJid === jid)) {
                        const rawParticipant = quotedMsg.fromMe 
                            ? instance.socket.user?.id 
                            : (quotedMsg.senderJid || quotedMsg.remoteJid);
                        
                        let cleanParticipant: string | undefined = undefined;
                        if (rawParticipant) {
                            const [userPart, domain] = rawParticipant.split('@');
                            const cleanUser = userPart.split(':')[0];
                            cleanParticipant = domain ? `${cleanUser}@${domain}` : cleanUser;
                        }

                        quotedOption = {
                            key: {
                                remoteJid: quotedMsg.remoteJid,
                                fromMe: quotedMsg.fromMe,
                                id: quotedMsg.keyId,
                                participant: cleanParticipant
                            },
                            message: {
                                conversation: quotedMsg.content || ""
                            }
                        };
                    }
                }
            } catch (e) {
                console.error("Error fetching quoted message (non-fatal):", e);
            }
        }

        let msgPayload: ChatMessagePayload = { ...messagePayload };

        // Normalize "text" to "caption" if a media message is sent with "text"
        if (msgPayload.text && (msgPayload.image || msgPayload.video || msgPayload.document || msgPayload.audio)) {
            if (!msgPayload.caption) {
                msgPayload.caption = msgPayload.text;
            }
            delete msgPayload.text;
        }

        const stickerUrl = getMediaUrl(msgPayload.sticker);
        if (msgPayload.sticker && stickerUrl) {
            const pack = getStringProperty(msgPayload.sticker, "pack") || "WA-AKG Bot";
            const author = getStringProperty(msgPayload.sticker, "author") || "WA-AKG";
            try {
                const res = await fetch(stickerUrl);
                if (!res.ok) throw new Error(`Failed to fetch sticker media`);
                const buffer = await res.arrayBuffer();
                const sticker = new Sticker(Buffer.from(buffer), {
                    pack,
                    author,
                    type: "full",
                    quality: 50
                });
                msgPayload = { sticker: await sticker.toBuffer() };
            } catch (error) {
                throw new Error(`Failed to generate sticker from URL: ${errorMessage(error)}`);
            }
        }

        const imageUrl = getMediaUrl(msgPayload.image);
        if (imageUrl) {
            try {
                const res = await fetch(imageUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
                const buffer = await res.arrayBuffer();
                msgPayload.image = Buffer.from(buffer);
            } catch (error) {
                throw new Error(`Failed to fetch image from URL: ${errorMessage(error)}`);
            }
        }

        const videoUrl = getMediaUrl(msgPayload.video);
        if (videoUrl) {
            try {
                const res = await fetch(videoUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
                const buffer = await res.arrayBuffer();
                msgPayload.video = Buffer.from(buffer);
            } catch (error) {
                throw new Error(`Failed to fetch video from URL: ${errorMessage(error)}`);
            }
        }

        const documentUrl = getMediaUrl(msgPayload.document);
        if (documentUrl) {
            try {
                const res = await fetch(documentUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
                const buffer = await res.arrayBuffer();
                msgPayload.document = Buffer.from(buffer);
            } catch (error) {
                throw new Error(`Failed to fetch document from URL: ${errorMessage(error)}`);
            }
        }

        const audioUrl = getMediaUrl(msgPayload.audio);
        if (audioUrl) {
            try {
                const res = await fetch(audioUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
                const buffer = await res.arrayBuffer();
                msgPayload.audio = Buffer.from(buffer);
            } catch (error) {
                throw new Error(`Failed to fetch audio from URL: ${errorMessage(error)}`);
            }
        }

        if (msgPayload.text && mentions && Array.isArray(mentions)) {
            msgPayload.mentions = mentions;
        }

        const options = quotedOption ? { quoted: quotedOption } : {};

        const sendResult = await instance.socket.sendMessage(jid, msgPayload, options);

        if (sendResult && !controlledWhatsAppTest) {
            onMessageSent(sessionId, sendResult).catch(error => console.error("Webhook error:", error));
        }

        return sendResult;
    }

    /**
     * Send a media message locally from a buffer.
     */
    static async sendMediaMessage(
        sessionId: string,
        jid: string,
        buffer: Buffer,
        type: string,
        mimetype: string,
        fileName: string,
        caption: string
    ) {
        assertOperationalMode("manual-media-send", sessionId);
        const instance = waManager.getInstance(sessionId);
        if (!instance || !instance.socket) {
            throw new Error("WhatsApp session is disconnected or not found");
        }

        const messageOptions: { caption?: string; mimetype: string } = { mimetype };
        if (caption) messageOptions.caption = caption;

        let content: AnyMessageContent;

        if (type === 'image') {
            content = { image: buffer, ...messageOptions };
        } else if (type === 'video') {
            content = { video: buffer, ...messageOptions };
        } else if (type === 'audio') {
            content = { audio: buffer, mimetype: 'audio/mp4', ptt: false };
        } else if (type === 'voice') {
            content = { audio: buffer, mimetype: 'audio/mp4', ptt: true };
        } else if (type === 'document') {
            content = { document: buffer, ...messageOptions, fileName };
        } else if (type === 'sticker') {
            const sticker = new Sticker(buffer, {
                pack: "WA-AKG Bot",
                author: "WA-AKG",
                type: "full",
                quality: 50
            });
            content = { sticker: await sticker.toBuffer() };
        } else {
            content = { document: buffer, ...messageOptions, fileName };
        }

        const sendResult = await instance.socket.sendMessage(jid, content);

        if (sendResult) {
            onMessageSent(sessionId, sendResult).catch(error => console.error("Webhook error:", error));
        }

        return sendResult;
    }
}
