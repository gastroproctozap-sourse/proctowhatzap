import { prisma } from "@/lib/prisma";
import type { WASocket, WAMessage, Contact } from "@whiskeysockets/baileys";
import { normalizeMessageContent } from "@whiskeysockets/baileys";
import { onMessageReceived, onMessageSent, dispatchWebhook, downloadAndSaveMedia } from "@/lib/webhook";
import { setSessionStartTime } from "../bot/command-handler";
import { handlePersistedResponse } from "../ai/runtime";
import { attendanceService } from "../ai/attendance-runtime-service";
import { resolveToPhoneJid, isLidJid, normalizeJid } from "@/lib/jid-utils";
import { emitConversationMessageUpdates } from "@/lib/attendance-socket";

import { Server } from "socket.io";
import { logger } from "@/lib/logger";
import {
    controlledWhatsAppTestContactJid,
    isControlledTestMode,
    isControlledWhatsAppTestAccount,
    isControlledWhatsAppTestSession,
    isIsolatedDevMode,
    isIsolatedDevAccount,
    isIsolatedDevDirectKey,
} from "@/lib/runtime-mode";

type PersistedStoreMessage = {
    id: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string | null;
    fromMe: boolean;
    keyId: string;
    content: string | null;
    status: string;
    timestamp: Date;
    [key: string]: unknown;
};

type StoreDatabase = {
    findSessionId(sessionId: string): Promise<{ id: string } | null>;
    findSessionConfig(sessionId: string): Promise<{ config: unknown } | null>;
    findBotConfig(sessionDbId: string): Promise<unknown>;
    findMessage(sessionDbId: string, keyId: string): Promise<{ id: string; status: string } | null>;
    markMessageSent(id: string): Promise<void>;
    findMessageContent(sessionDbId: string, keyId: string): Promise<{ content: string | null } | null>;
    updateMessageContent(sessionDbId: string, keyId: string, content: string, status?: "FAILED"): Promise<void>;
    findStoredMessage(sessionDbId: string, keyId: string): Promise<PersistedStoreMessage | null>;
    createMessage(args: Parameters<typeof prisma.message.create>[0]): Promise<PersistedStoreMessage>;
    upsertContact(args: Parameters<typeof prisma.contact.upsert>[0]): Promise<unknown>;
};

type StoreEffects = {
    downloadMedia: typeof downloadAndSaveMedia;
    normalizeJid: typeof normalizeJid;
    isLidJid: typeof isLidJid;
    resolveToPhoneJid: typeof resolveToPhoneJid;
    dispatchWebhook: typeof dispatchWebhook;
    onMessageSent: typeof onMessageSent;
    onMessageReceived: typeof onMessageReceived;
    emitMessageUpdates: typeof emitConversationMessageUpdates;
};

const storeDatabase: StoreDatabase = {
    findSessionId: async sessionId => {
        const session = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
        return session ? { id: session.id } : null;
    },
    findSessionConfig: sessionId => prisma.session.findUnique({ where: { sessionId }, select: { config: true } }),
    findBotConfig: sessionDbId => prisma.botConfig.findUnique({ where: { sessionId: sessionDbId } }),
    findMessage: (sessionDbId, keyId) => prisma.message.findUnique({
        where: { sessionId_keyId: { sessionId: sessionDbId, keyId } },
        select: { id: true, status: true }
    }),
    markMessageSent: async id => { await prisma.message.update({ where: { id }, data: { status: "SENT" } }); },
    findMessageContent: (sessionDbId, keyId) => prisma.message.findFirst({
        where: { sessionId: sessionDbId, keyId },
        select: { content: true }
    }),
    updateMessageContent: async (sessionDbId, keyId, content, status) => {
        await prisma.message.updateMany({
            where: { sessionId: sessionDbId, keyId },
            data: { content, ...(status ? { status } : {}) }
        });
    },
    findStoredMessage: (sessionDbId, keyId) => prisma.message.findFirst({
        where: { sessionId: sessionDbId, keyId }
    }),
    createMessage: args => prisma.message.create(args),
    upsertContact: args => prisma.contact.upsert(args)
};

const storeEffects: StoreEffects = {
    downloadMedia: downloadAndSaveMedia,
    normalizeJid,
    isLidJid,
    resolveToPhoneJid,
    dispatchWebhook,
    onMessageSent,
    onMessageReceived,
    emitMessageUpdates: emitConversationMessageUpdates
};

export type SessionStoreTestAdapters = {
    database?: Partial<StoreDatabase>;
    effects?: Partial<StoreEffects>;
    response?: Parameters<typeof handlePersistedResponse>[5];
};

function isControlledWhatsAppDirectTarget(
    key: { remoteJid?: string | null; remoteJidAlt?: string | null },
    allowedJid: string,
) {
    const remoteJid = key.remoteJid || "";
    return remoteJid === allowedJid
        || (remoteJid.endsWith("@lid") && key.remoteJidAlt === allowedJid);
}

function isControlledWhatsAppTextMessage(msg: WAMessage, allowedJid: string) {
    if (!isControlledWhatsAppDirectTarget(msg.key, allowedJid) || !msg.message) return false;
    const content = normalizeMessageContent(msg.message);
    return typeof content?.conversation === "string"
        || typeof content?.extendedTextMessage?.text === "string";
}

function isIsolatedDevTextMessage(msg: WAMessage) {
    if (!isIsolatedDevDirectKey(msg.key) || !msg.message || msg.participant) return false;
    const message = msg.message;
    const keys = Object.keys(message);
    if (keys.length !== 1) return false;
    if (keys[0] === "conversation") return typeof message.conversation === "string";
    if (keys[0] !== "extendedTextMessage" || !message.extendedTextMessage) return false;
    const text = message.extendedTextMessage;
    // Reject quoted messages, mentions and any other embedded routing/context metadata.
    return typeof text.text === "string" && Object.keys(text).every(key => key === "text");
}

export const bindSessionStore = (
    sock: WASocket,
    sessionId: string,
    io: Server | null,
    adapters: SessionStoreTestAdapters = {},
    isCurrentConnected: () => boolean = () => false,
) => {
    const database = { ...storeDatabase, ...adapters.database };
    const effects = { ...storeEffects, ...adapters.effects };

    // Set start time for uptime command
    setSessionStartTime(sessionId);

    // First, get the database Session ID (cuid)
    let dbSessionId: string | null = null;

    // Initialize by fetching the session ID
    (async () => {
        const session = await database.findSessionId(sessionId);
        if (session) {
            dbSessionId = session.id;
            logger.info("Store", `Message store initialized for session ${sessionId} (db: ${dbSessionId})`);
        } else {
            logger.error("Store", `Session ${sessionId} not found for message store`);
        }
    })();

    const testContactJid = controlledWhatsAppTestContactJid(sessionId);
    const isolated = isIsolatedDevMode();
    const isolatedValid = () => isIsolatedDevMode() && isCurrentConnected()
        && isIsolatedDevAccount(sock.user?.id);
    if (isControlledTestMode() || isolated) {
        if (!isolated && (!isControlledWhatsAppTestSession(sessionId) || !testContactJid)) {
            throw new Error("CONTROLLED_TEST_MODE:whatsapp-store-session-not-approved");
        }
        sock.ev.on("messages.upsert", async ({ messages, type }) => {
            if (
                (type !== "notify" && type !== "append")
                || (isolated ? !isolatedValid() : !isControlledWhatsAppTestAccount(sessionId, sock.user?.id))
            ) return;
            const allowedMessages = messages.filter(msg => isolated
                ? isIsolatedDevTextMessage(msg)
                : Boolean(testContactJid && isControlledWhatsAppTextMessage(msg, testContactJid)));
            if (allowedMessages.length === 0) return;
            io?.to(sessionId).emit("message.upsert", { messages: allowedMessages, type });

            if (!dbSessionId) {
                const session = await database.findSessionId(sessionId);
                if (!session) return;
                dbSessionId = session.id;
            }

            const config = await database.findBotConfig(dbSessionId);
            const processedMessages: PersistedStoreMessage[] = [];
            for (const msg of allowedMessages) {
                try {
                    if (isolated && (!isolatedValid() || !isIsolatedDevTextMessage(msg))) return;
                    const savedMessage = await processAndSaveMessage(
                        msg, dbSessionId, sessionId, false, sock, config, io, database, effects
                    );
                    if (savedMessage) processedMessages.push(savedMessage);
                    if (type === "notify") {
                        if (isolated && (!isolatedValid() || !isIsolatedDevTextMessage(msg))) return;
                        await handlePersistedResponse(sock, sessionId, msg, Boolean(savedMessage), io, adapters.response, isolatedValid);
                    }
                } catch (error) {
                    logger.error("Store", "Error saving controlled WhatsApp test message", error);
                }
            }

            if (processedMessages.length > 0) {
                const serialized = processedMessages.map(message => ({
                    ...message,
                    timestamp: message.timestamp instanceof Date ? message.timestamp.toISOString() : message.timestamp
                }));
                await effects.emitMessageUpdates(io ?? undefined, sessionId, serialized, async jid => {
                    const assignment = await attendanceService.getAssignedHandler(sessionId, jid);
                    if (!assignment.ok) {
                        logger.error("Store", "Unable to resolve assigned handler for live message update:", assignment.error);
                        return null;
                    }
                    return assignment.value;
                });
            }
        });

        sock.ev.on("messages.update", async updates => {
            if (!dbSessionId || (isolated ? !isolatedValid() : !isControlledWhatsAppTestAccount(sessionId, sock.user?.id))) return;
            for (const update of updates) {
                if (!update.key?.id || (isolated
                    ? !isolatedValid() || !isIsolatedDevDirectKey(update.key)
                    : !testContactJid || !isControlledWhatsAppDirectTarget(update.key, testContactJid))) continue;
                const statusMap: Record<number, "PENDING" | "SENT" | "DELIVERED" | "READ"> = {
                    0: "PENDING",
                    1: "SENT",
                    2: "DELIVERED",
                    3: "READ",
                    4: "READ",
                };
                const status = statusMap[update.update?.status || 0] || "PENDING";
                try {
                    await prisma.message.updateMany({
                        where: { sessionId: dbSessionId, keyId: update.key.id },
                        data: { status },
                    });
                } catch (error) {
                    logger.error("Store", "Error updating controlled WhatsApp test message status", error);
                }
            }
        });
        return;
    }

    // Handle Messages
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        // A listener installed in normal mode must not continue after a runtime
        // transition into isolated mode; only the isolated listener is scoped.
        if (isIsolatedDevMode()) return;
        // Process all message types: notify, append, and history sync
        if (type !== 'notify' && type !== 'append') {
            // For history sync, we still want to save messages
            logger.debug("Store", `Received ${messages.length} messages of type: ${type}`);
        }

        // Emit to socket room for real-time frontend updates
        if (type === 'notify' || type === 'append') {
            io?.to(sessionId).emit('message.upsert', { messages, type });
        }

        // Ensure we have the database session ID
        if (!dbSessionId) {
            const session = await database.findSessionId(sessionId);
            if (!session) return;
            dbSessionId = session.id;
        }

        const processedMessages = [];

        // Fetch Bot Config for auto-read & welcome message
        const config = await database.findBotConfig(dbSessionId);

        for (const msg of messages) {
            try {
                if (isIsolatedDevMode()) return;
                // Auto Read Logic
                if (type === 'notify' && (config as any)?.autoRead && !msg.key.fromMe) {
                    await sock.readMessages([msg.key]);
                }

                const savedMessage = await processAndSaveMessage(
                    msg, dbSessionId, sessionId, type === 'notify', sock, config, io, database, effects
                );
                if (savedMessage) {
                    processedMessages.push(savedMessage);
                }

                // One response decision only, after durable inbound persistence.
                if (type === 'notify') {
                    if (isIsolatedDevMode()) return;
                    await handlePersistedResponse(sock, sessionId, msg, Boolean(savedMessage), io, adapters.response);
                }
            } catch (error) {
                logger.error("Store", "Error saving message", error);
            }
        }

        // Emit to socket room for real-time frontend updates
        if (processedMessages.length > 0) {
            // Serialize for frontend: convert Date to ISO string
            const serialized = processedMessages.map((m: any) => ({
                ...m,
                timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : m.timestamp
            }));
            logger.debug("Socket", `Emitting message.update for ${serialized.length} messages in session ${sessionId}`);
            await effects.emitMessageUpdates(io ?? undefined, sessionId, serialized, async jid => {
                const assignment = await attendanceService.getAssignedHandler(sessionId, jid);
                if (!assignment.ok) {
                    logger.error("Store", "Unable to resolve assigned handler for live message update:", assignment.error);
                    return null;
                }
                return assignment.value;
            });
        }
    });

    // Handle Message History Sync (when connecting for the first time or syncing)
    sock.ev.on('messaging-history.set', async ({ messages, chats, contacts, isLatest }) => {
        logger.info("Store", `History sync: ${messages?.length || 0} messages, ${chats?.length || 0} chats, ${contacts?.length || 0} contacts, latest: ${isLatest}`);

        // Ensure we have the database session ID
        if (!dbSessionId) {
            const session = await database.findSessionId(sessionId);
            if (!session) return;
            dbSessionId = session.id;
        }

        // Save all historical messages
        if (messages && messages.length > 0) {
            logger.info("Store", `Syncing ${messages.length} historical messages...`);
            for (const msg of messages) {
                try {
                    await processAndSaveMessage(msg, dbSessionId, sessionId, false, sock, undefined, io, database, effects);
                } catch (error) {
                    logger.error("Store", "Error saving historical message", error);
                }
            }
            logger.success("Store", `Finished syncing ${messages.length} historical messages`);
        }


        // Note: Contacts and Chats are synced by src/modules/whatsapp/store/contacts.ts
        // We only handle messages here to avoid P2002 Unique Constraint Race Conditions.
        logger.debug("Store", `Finished syncing messages`);
    });

    // Handle Contacts Upsert
    sock.ev.on('contacts.upsert', async (contacts) => {
        // Ensure we have the database session ID
        if (!dbSessionId) {
            const session = await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
            if (!session) return;
            dbSessionId = session.id;
        }

        for (const c of contacts) {
            try {
                if (!c.id) continue;
                await prisma.contact.upsert({
                    where: { sessionId_jid: { sessionId: dbSessionId, jid: c.id } },
                    create: {
                        sessionId: dbSessionId,
                        jid: c.id,
                        // @ts-ignore
                        lid: c.lid || undefined,
                        name: c.name || c.notify || c.verifiedName,
                        notify: c.notify,
                        // @ts-ignore
                        verifiedName: c.verifiedName,
                        profilePic: c.imgUrl || undefined,
                        data: c as any
                    },
                    update: {
                        // @ts-ignore
                        lid: c.lid || undefined,
                        name: c.name || undefined,
                        notify: c.notify || undefined,
                        // @ts-ignore
                        verifiedName: c.verifiedName || undefined,
                        profilePic: c.imgUrl || undefined,
                        data: c as any
                    }
                });

                // Dispatch webhook for contact update
                dispatchWebhook(sessionId, "contact.update", { jid: c.id, name: c.name, notify: c.notify });
            } catch (e) {
                logger.error("Store", "Error saving contact", e);
            }
        }
    });

    // Handle Message Status Updates
    sock.ev.on('messages.update', async (updates) => {
        if (!dbSessionId) return;

        for (const update of updates) {
            try {
                const keyId = update.key?.id;
                if (!keyId) continue;

                const statusMap: Record<number, string> = {
                    0: 'PENDING',
                    1: 'SENT',
                    2: 'DELIVERED',
                    3: 'READ',
                    4: 'READ', // Played
                };

                const status = statusMap[update.update?.status || 0] || 'PENDING';

                await prisma.message.updateMany({
                    where: { sessionId: dbSessionId, keyId },
                    data: { status: status as any }
                });

                // Dispatch webhook for message status update
                dispatchWebhook(sessionId, "message.status", {
                    keyId,
                    remoteJid: update.key?.remoteJid,
                    status
                });
            } catch (e) {
                logger.error("Store", "Error updating message status", e);
            }
        }
    });

    // Handle Group Updates
    sock.ev.on('groups.update', async (updates) => {
        if (!dbSessionId) return;

        for (const update of updates) {
            try {
                if (!update.id) continue;
                
                // Keep DB in sync
                const updateData: any = {};
                if (update.subject !== undefined) updateData.subject = update.subject;
                if (update.desc !== undefined) updateData.description = update.desc;
                if (update.restrict !== undefined) updateData.restrict = update.restrict;
                if (update.announce !== undefined) updateData.announce = update.announce;
                if (update.owner !== undefined) updateData.ownerJid = update.owner;
                if (update.linkedParent !== undefined) updateData.linkedParentJid = update.linkedParent;
                if (update.isCommunity !== undefined) updateData.isCommunity = update.isCommunity;

                if (Object.keys(updateData).length > 0) {
                    await prisma.group.updateMany({
                        where: { sessionId: dbSessionId, jid: update.id },
                        data: updateData
                    });
                }
                
                // Trigger webhook
                dispatchWebhook(sessionId, "group.update", {
                    jid: update.id,
                    ...update
                });
            } catch (e) {
                logger.error("Store", "Error in groups.update handling", e);
            }
        }
    });

    // Handle Group Participants Update
    sock.ev.on('group-participants.update', async (update) => {
        if (!dbSessionId || !update.id) return;

        try {
            // update.id is the group JID
            // update.participants is array of JIDs
            // update.action is 'add', 'remove', 'promote', 'demote'
            dispatchWebhook(sessionId, "group.participant", {
                jid: update.id,
                action: update.action,
                participants: update.participants
            });
            
            // To properly resync the group participants in DB, it's safer to re-fetch the entire group metadata
            // But we don't await strictly to not block the socket
            sock.groupMetadata(update.id).then(async (g) => {
                await prisma.group.updateMany({
                    where: { sessionId: dbSessionId as string, jid: update.id as string },
                    data: { participants: g.participants as any }
                });
            }).catch(e => {
                 logger.debug("Store", "Failed to refresh group participants metadata", e);
            });
        } catch (e) {
            logger.error("Store", "Error in group-participants.update handling", e);
        }
    });
};

async function processAndSaveMessage(
    msg: WAMessage,
    dbSessionId: string,
    sessionId: string,
    triggerWebhook: boolean,
    sock?: WASocket,
    config?: any,
    io?: Server | null,
    database: StoreDatabase = storeDatabase,
    effects: StoreEffects = storeEffects
) {
    const keyId = msg.key.id;
    const remoteJid = msg.key.remoteJid;
    const fromMe = msg.key.fromMe;
    const pushName = msg.pushName;
    const timestamp = msg.messageTimestamp
        ? new Date((typeof msg.messageTimestamp === 'number' ? msg.messageTimestamp : Number(msg.messageTimestamp)) * 1000)
        : new Date();

    // Filter out Protocol & Empty Messages
    if (!msg.message) return false;
    if (!keyId || !remoteJid) return false;

    // Ignore specific technical message types
    const messageKeys = Object.keys(msg.message);

    // Check for message edit/revoke protocol messages FIRST
    if (messageKeys.includes('protocolMessage')) {
        const pMessage = msg.message.protocolMessage;
        const targetKeyId = pMessage?.key?.id;

        // Message Edit (Type 14)
        if (pMessage?.type === 14 && targetKeyId) {
            const editContent = pMessage?.editedMessage;
            if (editContent) {
                // Determine new text
                const normalizedEdit = normalizeMessageContent(editContent);
                let newText = "";
                if (normalizedEdit?.conversation) newText = normalizedEdit.conversation;
                else if (normalizedEdit?.extendedTextMessage?.text) newText = normalizedEdit.extendedTextMessage.text;

                // Update DB safely
                await prisma.message.updateMany({
                    where: { sessionId: dbSessionId, keyId: targetKeyId },
                    data: { content: newText } // Note: we don't update timestamp of original
                });

                // Trigger Webhook
                if (triggerWebhook) {
                    dispatchWebhook(sessionId, "message.edited", {
                        keyId: targetKeyId,
                        newContent: newText,
                        remoteJid,
                        fromMe
                    });
                }
            }
            return null; // Stop processing as new message
        }

        // Message Revoke/Deleted (Type 0)
        if (pMessage?.type === 0 && targetKeyId) {
            // Check anti-delete config
            let antiDeleteEnabled = false;
            try {
                const session = await database.findSessionConfig(sessionId);
                antiDeleteEnabled = Boolean(
                    session?.config && typeof session.config === "object" && "antiDelete" in session.config
                        ? session.config.antiDelete
                        : false
                );
            } catch {}

            if (antiDeleteEnabled) {
                // Anti-delete: read original, keep content, append marker
                const orig = await database.findMessageContent(dbSessionId, targetKeyId);
                const preserved = (orig?.content || "") + "\n\n🛡️ [Deleted by sender — preserved]";
                await database.updateMessageContent(dbSessionId, targetKeyId, preserved);
                // Re-fetch & re-emit so frontend updates
                const updated = await database.findStoredMessage(dbSessionId, targetKeyId);
                if (updated) {
                    await effects.emitMessageUpdates(io ?? undefined, sessionId, [{
                        ...updated,
                        timestamp: updated.timestamp instanceof Date ? updated.timestamp.toISOString() : updated.timestamp
                    }], async jid => {
                        const assignment = await attendanceService.getAssignedHandler(sessionId, jid);
                        if (!assignment.ok) {
                            logger.error("Store", "Unable to resolve assigned handler for live message update:", assignment.error);
                            return null;
                        }
                        return assignment.value;
                    });
                }
            } else {
                // Normal: mark as deleted
                await prisma.message.updateMany({
                    where: { sessionId: dbSessionId, keyId: targetKeyId },
                    data: { content: "[This message was deleted]", status: "FAILED" }
                });
            }

            // Trigger Webhook
            if (triggerWebhook) {
                effects.dispatchWebhook(sessionId, "message.deleted", {
                    keyId: targetKeyId,
                    remoteJid,
                    fromMe
                });
            }
            return null;
        }
    }

    const ignoredTypes = [
        'protocolMessage',
        'senderKeyDistributionMessage',
        'reactionMessage', // Optional: User might want reactions, but usually "kosong" means junk
        'keepInChatMessage'
    ];

    // If message only contains ignored types, skip (since edit and revoke handled above)
    if (messageKeys.every(k => ignoredTypes.includes(k))) {
        logger.debug("Store", `Skipping technical message: ${keyId} (${messageKeys.join(', ')})`);
        return null;
    }

    // Check if message already exists to avoid duplicates
    // Baileys 'notify' event can sometimes trigger multiple times or for history
    // Baileys 'notify' event can sometimes trigger multiple times or for history
    const existingMessage = await database.findMessage(dbSessionId, keyId);

    if (existingMessage) {
        // Message exists! Update status if changed, but DO NOT re-trigger webhooks/bot
        if (fromMe && existingMessage.status !== 'SENT') {
            await database.markMessageSent(existingMessage.id);
        }
        // Return null to indicate "Not New"
        return null;
    }

    // Debug fromMe issue (Keep this for a while)
    if (fromMe === undefined || fromMe === null) {
        logger.warn("Store", `[DEBUG] Message ${keyId} has fromMe=${fromMe}. Key:`, msg.key);
    }

    const messageContent = normalizeMessageContent(msg.message);
    let text = "";
    let messageType = "TEXT";

    // Extract content based on message type
    if (messageContent?.conversation) {
        text = messageContent.conversation;
    } else if (messageContent?.extendedTextMessage?.text) {
        text = messageContent.extendedTextMessage.text;
    } else if (messageContent?.imageMessage) {
        messageType = "IMAGE";
        text = messageContent.imageMessage.caption || "";
    } else if (messageContent?.videoMessage) {
        messageType = "VIDEO";
        text = messageContent.videoMessage.caption || "";
    } else if (messageContent?.audioMessage) {
        messageType = "AUDIO";
    } else if (messageContent?.documentMessage) {
        messageType = "DOCUMENT";
        text = messageContent.documentMessage.fileName || "";
    } else if (messageContent?.stickerMessage) {
        messageType = "STICKER";
    } else if (messageContent?.locationMessage) {
        messageType = "LOCATION";
        text = `${messageContent.locationMessage.degreesLatitude},${messageContent.locationMessage.degreesLongitude}`;
    } else if (messageContent?.contactMessage) {
        messageType = "CONTACT";
        text = messageContent.contactMessage.displayName || "";
    } else if (messageContent?.listResponseMessage) {
        // Clique em lista interativa: o rowId determinístico ("menu:<acao>")
        // segue como texto para o attend rotear pelos mecanismos existentes.
        messageType = "TEXT";
        text = messageContent.listResponseMessage.singleSelectReply?.selectedRowId
            || messageContent.listResponseMessage.title
            || "";
    } else if (messageContent?.buttonsResponseMessage) {
        // Clique em botão de resposta rápida: mesmo contrato do rowId.
        messageType = "TEXT";
        text = messageContent.buttonsResponseMessage.selectedButtonId
            || messageContent.buttonsResponseMessage.selectedDisplayText
            || "";
    } else if (messageContent?.interactiveResponseMessage) {
        // Clique em botão/lista interativa nativa (native_flow): o id
        // determinístico ("menu:<acao>") volta em paramsJson ou no
        // singleSelectReply dependendo do cliente.
        messageType = "TEXT";
        const reply = messageContent.interactiveResponseMessage;
        const paramsJson = reply.nativeFlowResponseMessage?.paramsJson;
        if (paramsJson) {
            try {
                const params = JSON.parse(paramsJson) as { id?: unknown };
                text = typeof params?.id === "string" ? params.id : "";
            } catch {
                text = "";
            }
        }
        text = text || reply.body?.text || "";
    } else if (messageContent?.templateButtonReplyMessage) {
        // Alguns clientes devolvem o toque de botão neste formato.
        messageType = "TEXT";
        text = messageContent.templateButtonReplyMessage.selectedId
            || messageContent.templateButtonReplyMessage.selectedDisplayText
            || "";
    }

    // Determine effective participant for groups
    // Determine effective participant for groups with standard logic
    const isGroup = remoteJid.endsWith("@g.us");
    const remoteJidAlt = msg.key.remoteJidAlt; // LID/Phone JID handling
    let senderJid = fromMe ? undefined : (isGroup ? (msg.key.participant || msg.participant) : remoteJid);

    // Prefer remoteJidAlt for DMs if available (matches webhook logic)
    if (!fromMe && !isGroup && remoteJidAlt) {
        senderJid = remoteJidAlt;
    }

    // --- Normalize LID JIDs to @s.whatsapp.net ---
    let normalizedRemoteJid = remoteJid;
    if (effects.isLidJid(remoteJid)) {
        normalizedRemoteJid = await effects.resolveToPhoneJid(remoteJid, dbSessionId, remoteJidAlt);
    }
    if (senderJid && effects.isLidJid(senderJid)) {
        senderJid = await effects.resolveToPhoneJid(senderJid, dbSessionId, remoteJidAlt);
    }


    // Download Media First (to save URL to DB)
    let fileUrl: string | null = null;
    try {
        fileUrl = await effects.downloadMedia(msg, sessionId);
    } catch (e) {
        logger.error("Store", "Error downloading media in store", e);
    }

    // Extract contextInfo (quoted message ID)
    let quoteId: string | null = null;
    if (msg.message) {
        const msgObj = msg.message as any;
        for (const key of Object.keys(msgObj)) {
            const inner = msgObj[key];
            if (inner && typeof inner === 'object' && inner !== null && 'contextInfo' in inner) {
                const contextInfo = (inner as any).contextInfo;
                if (contextInfo?.stanzaId) {
                    quoteId = contextInfo.stanzaId;
                    break;
                }
            }
        }
    }

    try {
        const newMessage = await database.createMessage({
            data: {
                sessionId: dbSessionId,
                remoteJid: effects.normalizeJid(normalizedRemoteJid),
                senderJid,
                fromMe: fromMe || false,
                keyId,
                pushName,
                type: messageType as any,
                content: text,
                mediaUrl: fileUrl, // Save Media URL
                status: fromMe ? "SENT" : "PENDING",
                timestamp,
                quoteId
            }
        });
        
        // Ensure contact exists (Upsert Contact)
        const finalRemoteJid = effects.normalizeJid(normalizedRemoteJid);
        if (remoteJid && !remoteJid.includes('@g.us') && !remoteJid.includes('status@broadcast')) {
            const contactJid = finalRemoteJid; // Use fully normalized JID
            const contactData: any = {
                sessionId: dbSessionId,
                jid: contactJid
            };

            // Only update name/notify if message is FROM the contact (not from me)
            if (!fromMe) {
                if (pushName) contactData.notify = pushName;
                if (pushName) contactData.name = pushName;
            }

            await database.upsertContact({
                where: { sessionId_jid: { sessionId: dbSessionId, jid: contactJid } },
                create: {
                    sessionId: dbSessionId,
                    jid: contactJid,
                    notify: !fromMe ? pushName : undefined,
                    name: !fromMe ? pushName : undefined,
                    // @ts-ignore
                    remoteJidAlt: remoteJidAlt || undefined
                },
                update: !fromMe ? {
                    notify: pushName,
                    // @ts-ignore
                    remoteJidAlt: remoteJidAlt || undefined
                } : {}
            });

            // Welcome is selected by the unified post-persistence coordinator.
        }

        // Trigger webhook for new messages only (not history sync)
        if (triggerWebhook) {
            if (fromMe) {
                effects.onMessageSent(sessionId, msg, fileUrl).catch(e => logger.error("Webhook", "Error in onMessageSent", e));
            } else {
                effects.onMessageReceived(sessionId, msg, fileUrl).catch(e => logger.error("Webhook", "Error in onMessageReceived", e));
            }
        }

        return newMessage;
    } catch (e: any) {
        logger.error("Store", "Error saving message query", e);
        throw e;
    }
}
// Placeholder - verified that I need to find the logic first
