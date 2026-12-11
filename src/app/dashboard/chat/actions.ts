"use server";

import { prisma } from "@/lib/prisma";
import { ChatService } from "@/modules/whatsapp/chat.service";
import { getAuthenticatedUserForAction } from "@/lib/server-action-auth";
import { canAccessSession, isSessionOwner } from "@/lib/api-auth";
import { manualSendFingerprint, ManualSendError, sendManuallyOnce } from "@/modules/whatsapp/ai/manual-send";
import { attendanceService, requireAttendanceHistoryProvider } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { guardAttendanceSend } from "@/modules/whatsapp/ai/attendance-send-runtime";
import { attendanceDto } from "@/modules/whatsapp/ai/attendance-dto";
import { changeAttendanceForPrincipal } from "@/modules/whatsapp/ai/attendance-command-handler";
import { createResponseJournal } from "@/modules/whatsapp/ai/journal";
import { hasHumanReferral, listActiveHumanReferrals } from "@/modules/whatsapp/ai/human-referral-queue";
import { coordinateResponse } from "@/modules/whatsapp/ai/coordinator";
import {
    createControlledWhatsAppTestJournal,
    createControlledWhatsAppTestReadJournal,
    createSyntheticAttendanceJournal,
    SYNTHETIC_ATTENDANCE_CONTACT_ID,
    SYNTHETIC_ATTENDANCE_CONTACT_NAME,
    SYNTHETIC_ATTENDANCE_JID,
    SYNTHETIC_ATTENDANCE_MESSAGE_ID,
    SYNTHETIC_ATTENDANCE_MESSAGE_KEY,
    SYNTHETIC_ATTENDANCE_MESSAGE_TEXT,
    SYNTHETIC_ATTENDANCE_SESSION_DB_ID,
    SYNTHETIC_ATTENDANCE_SESSION_ID,
} from "@/modules/whatsapp/ai/synthetic-attendance-journal";
import {
    finalizeAttendanceCommand,
    getAttendanceFinalizationRecord,
    readAttendanceFinalizationRecord,
    type AttendanceFinalizationIntent,
} from "@/modules/whatsapp/ai/attendance-command-finalizer";
import {
    controlledWhatsAppTestContactJid,
    controlledWhatsAppTestReadContactJid,
    isControlledTestMode,
    isControlledWhatsAppTestMode,
    isControlledWhatsAppTestSession,
} from "@/lib/runtime-mode";
import {
    emitAttendanceUpdate,
    emitHumanReferralUpdate,
    removeAttendanceConversationRoom,
} from "@/lib/attendance-socket";
import {
    attendanceIntroDisplayName,
    attendanceIntroIdempotencyKey,
    attendanceIntroRetryIdempotencyKey,
    attendanceIntroText,
    claimAttendanceIntroRecovery,
    markAttendanceIntroRetrySent,
    markAttendanceIntroSent,
    markAttendanceIntroUnknown,
    readAttendanceIntro,
    readAttendanceIntroRecovery,
    recordAttendanceIntro,
    resolveAttendanceIntroRecovery,
} from "@/modules/whatsapp/ai/attendance-intro";

const CHAT_PAGE_SIZE = parseInt(process.env.NEXT_PUBLIC_CHAT_PAGE_SIZE || "50", 10);

function isSyntheticAttendanceSession(sessionId: string) {
    return isControlledTestMode() && sessionId === SYNTHETIC_ATTENDANCE_SESSION_ID;
}

function controlledAttendanceJid(sessionId: string) {
    if (isSyntheticAttendanceSession(sessionId)) return SYNTHETIC_ATTENDANCE_JID;
    const jid = controlledWhatsAppTestContactJid(sessionId);
    if (!jid) throw new Error("TF02_TEST_SESSION_SCOPE");
    return jid;
}

function assertAttendanceFixtureScope(sessionId: string, jid?: string) {
    if (!isControlledTestMode()) return;
    if (isControlledWhatsAppTestSession(sessionId)) {
        if (jid !== undefined && jid !== controlledWhatsAppTestContactJid(sessionId)) {
            throw new Error("ATTENDANCE_FIXTURE_SCOPE");
        }
        return;
    }
    if (sessionId !== SYNTHETIC_ATTENDANCE_SESSION_ID || (jid !== undefined && jid !== SYNTHETIC_ATTENDANCE_JID)) {
        throw new Error("ATTENDANCE_FIXTURE_SCOPE");
    }
}

async function attendanceJournalForSession(sessionId: string) {
    assertAttendanceFixtureScope(sessionId);
    if (isSyntheticAttendanceSession(sessionId)) return createSyntheticAttendanceJournal();
    if (isControlledWhatsAppTestSession(sessionId)) return createControlledWhatsAppTestJournal();
    return createResponseJournal();
}

async function verifyAttendanceDatabaseIdentity() {
    const identities = await prisma.$queryRaw<Array<{
        hostname: string;
        port: string;
        databaseName: string;
        account: string;
    }>>`SELECT CAST(@@hostname AS CHAR) AS hostname, CAST(@@port AS CHAR) AS port, CAST(DATABASE() AS CHAR) AS databaseName, CAST(CURRENT_USER() AS CHAR) AS account`;
    const identity = identities[0];
    if (
        identity?.hostname?.toLowerCase() !== "hujbb-wk-85911" ||
        identity.port !== "3306" ||
        identity.databaseName !== "whatzap" ||
        identity.account !== "whatzap_app@localhost"
    ) {
        throw new Error("ATTENDANCE_DATABASE_IDENTITY_MISMATCH");
    }
}

async function verifySyntheticAttendanceTarget(actorId?: string) {
    await verifyAttendanceDatabaseIdentity();
    const session = await prisma.session.findUnique({
        where: { sessionId: SYNTHETIC_ATTENDANCE_SESSION_ID },
        select: {
            id: true,
            sessionId: true,
            status: true,
            userId: true,
            user: { select: { role: true } },
        },
    });
    if (
        !session ||
        session.id !== SYNTHETIC_ATTENDANCE_SESSION_DB_ID ||
        session.status !== "STOPPED" ||
        session.user.role !== "SUPERADMIN" ||
        (actorId !== undefined && session.userId !== actorId)
    ) {
        throw new Error("APPROVED_SESSION_NOT_STOPPED");
    }
    return session;
}

async function verifyControlledWhatsAppTarget(sessionId: string) {
    const contactJid = controlledWhatsAppTestContactJid(sessionId);
    if (!isControlledWhatsAppTestSession(sessionId) || !contactJid) {
        throw new Error("TF02_TEST_SESSION_SCOPE");
    }
    await verifyAttendanceDatabaseIdentity();

    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: {
            id: true,
            sessionId: true,
            status: true,
            user: { select: { role: true } },
        },
    });
    if (!session || session.status !== "CONNECTED" || session.user.role !== "SUPERADMIN") {
        throw new Error("TF02_TEST_SESSION_NOT_READY");
    }

    await verifyTf02SessionAccess(session.id);
    return session;
}

async function verifyTf02SessionAccess(sessionDbId: string) {
    const access = await prisma.sessionAccess.findMany({
        where: { sessionId: sessionDbId },
        select: { canHandle: true, user: { select: { role: true, email: true } } },
    });
    const allowedStaff = new Set([
        "tf01a.staff-a@example.test",
        "tf01a.staff-b@example.test",
    ]);
    if (
        access.length !== allowedStaff.size
        || access.some(row => row.user.role !== "STAFF" || !row.canHandle || !allowedStaff.has(row.user.email))
    ) {
        throw new Error("TF02_TEST_SESSION_ACCESS_MISMATCH");
    }
}

async function verifyControlledWhatsAppReadTarget(sessionId: string, userRole: string, jid?: string) {
    const allowedJid = controlledWhatsAppTestReadContactJid(sessionId);
    if (!allowedJid || userRole !== "SUPERADMIN" || (jid !== undefined && jid !== allowedJid)) {
        throw new Error("ATTENDANCE_FIXTURE_SCOPE");
    }
    await verifyAttendanceDatabaseIdentity();
    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: { id: true, sessionId: true, user: { select: { role: true } } },
    });
    if (!session || session.user.role !== "SUPERADMIN") throw new Error("TF02_TEST_SESSION_NOT_READY");
    await verifyTf02SessionAccess(session.id);
    return { session, allowedJid };
}

async function verifyControlledAttendanceTarget(sessionId: string) {
    if (isSyntheticAttendanceSession(sessionId)) return verifySyntheticAttendanceTarget();
    return verifyControlledWhatsAppTarget(sessionId);
}

async function getVisibleAttendance(
    userId: string,
    sessionId: string,
    jid: string,
) {
    assertAttendanceFixtureScope(sessionId, jid);
    if (isControlledTestMode()) await verifyControlledAttendanceTarget(sessionId);
    const principal = { userId, authMethod: "session" as const };
    const attendance = await attendanceService.getAttendance(principal, sessionId, jid);
    if (attendance.ok || attendance.error !== "FORBIDDEN") return attendance;
    const journal = await attendanceJournalForSession(sessionId);
    if (!(await hasHumanReferral(journal, sessionId, jid))) return attendance;
    return attendanceService.getAttendanceForAssume(principal, sessionId, jid);
}

async function notifyEligibleHandlers(io: import("socket.io").Server | undefined, sessionId: string) {
    if (!io) return;
    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: { id: true, userId: true },
    });
    if (!session) return;
    const handlers = await prisma.sessionAccess.findMany({
        where: { sessionId: session.id, canHandle: true, user: { role: "STAFF" } },
        select: { userId: true },
    });
    // Inclui o owner da sessão: ele pode não ter SessionAccess e ainda assim
    // precisa do alerta de fila em tempo real.
    const recipients = [...handlers.map(handler => handler.userId), session.userId];
    emitHumanReferralUpdate(io, sessionId, recipients);
}

export async function createAttendanceTestFixture() {
    const user = await getAuthenticatedUserForAction();
    if (!user || user.role !== "SUPERADMIN") throw new Error("Forbidden");
    if (!isControlledTestMode()) throw new Error("CONTROLLED_TEST_MODE_REQUIRED");
    if (isControlledWhatsAppTestMode()) throw new Error("TF02_TEST_FIXTURE_CREATION_DISABLED");
    requireAttendanceHistoryProvider();

    const session = await verifySyntheticAttendanceTarget(user.id);

    const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
    if (!io) throw new Error("SOCKET_IO_UNAVAILABLE");

    const accesses = await prisma.sessionAccess.findMany({
        where: { sessionId: session.id },
        select: { canHandle: true, user: { select: { role: true } } },
    });
    if (
        accesses.length !== 3 ||
        accesses.some(access => access.user.role !== "STAFF") ||
        accesses.filter(access => access.canHandle).length !== 2 ||
        accesses.filter(access => !access.canHandle).length !== 1
    ) {
        throw new Error("APPROVED_SESSION_ACCESS_CHANGED");
    }

    const journal = await createSyntheticAttendanceJournal();
    const timestamp = new Date("2026-11-13T00:00:00.000Z");
    await prisma.$transaction(async tx => {
        const contact = await tx.contact.findUnique({
            where: {
                sessionId_jid: {
                    sessionId: session.id,
                    jid: SYNTHETIC_ATTENDANCE_JID,
                },
            },
        });
        if (
            contact &&
            (contact.id !== SYNTHETIC_ATTENDANCE_CONTACT_ID ||
                contact.name !== SYNTHETIC_ATTENDANCE_CONTACT_NAME ||
                contact.sessionId !== session.id ||
                contact.jid !== SYNTHETIC_ATTENDANCE_JID)
        ) {
            throw new Error("SYNTHETIC_FIXTURE_CONFLICT");
        }
        if (!contact) {
            await tx.contact.create({
                data: {
                    id: SYNTHETIC_ATTENDANCE_CONTACT_ID,
                    sessionId: session.id,
                    jid: SYNTHETIC_ATTENDANCE_JID,
                    name: SYNTHETIC_ATTENDANCE_CONTACT_NAME,
                },
            });
        }

        const messages = await tx.message.findMany({
            where: { sessionId: session.id, remoteJid: SYNTHETIC_ATTENDANCE_JID },
            select: {
                id: true,
                sessionId: true,
                remoteJid: true,
                senderJid: true,
                fromMe: true,
                keyId: true,
                pushName: true,
                type: true,
                content: true,
                status: true,
                timestamp: true,
                contactId: true,
            },
        });
        if (
            messages.some(message =>
                message.id !== SYNTHETIC_ATTENDANCE_MESSAGE_ID ||
                message.keyId !== SYNTHETIC_ATTENDANCE_MESSAGE_KEY
            )
        ) {
            throw new Error("SYNTHETIC_FIXTURE_CONFLICT");
        }
        const existingMessage = messages[0];
        if (
            existingMessage &&
            (existingMessage.sessionId !== session.id ||
                existingMessage.remoteJid !== SYNTHETIC_ATTENDANCE_JID ||
                existingMessage.senderJid !== SYNTHETIC_ATTENDANCE_JID ||
                existingMessage.fromMe ||
                existingMessage.pushName !== SYNTHETIC_ATTENDANCE_CONTACT_NAME ||
                existingMessage.type !== "TEXT" ||
                existingMessage.content !== SYNTHETIC_ATTENDANCE_MESSAGE_TEXT ||
                existingMessage.status !== "READ" ||
                existingMessage.timestamp.getTime() !== timestamp.getTime() ||
                existingMessage.contactId !== SYNTHETIC_ATTENDANCE_CONTACT_ID)
        ) {
            throw new Error("SYNTHETIC_FIXTURE_CONFLICT");
        }
        if (!existingMessage) {
            await tx.message.create({
                data: {
                    id: SYNTHETIC_ATTENDANCE_MESSAGE_ID,
                    sessionId: session.id,
                    remoteJid: SYNTHETIC_ATTENDANCE_JID,
                    senderJid: SYNTHETIC_ATTENDANCE_JID,
                    fromMe: false,
                    keyId: SYNTHETIC_ATTENDANCE_MESSAGE_KEY,
                    pushName: SYNTHETIC_ATTENDANCE_CONTACT_NAME,
                    type: "TEXT",
                    content: SYNTHETIC_ATTENDANCE_MESSAGE_TEXT,
                    status: "READ",
                    timestamp,
                    contactId: SYNTHETIC_ATTENDANCE_CONTACT_ID,
                },
            });
        }
    });

    const currentAttendance = await attendanceService.getAttendance(
        { userId: user.id, authMethod: "session" },
        SYNTHETIC_ATTENDANCE_SESSION_ID,
        SYNTHETIC_ATTENDANCE_JID,
    );
    if (!currentAttendance.ok) throw new Error("SYNTHETIC_ATTENDANCE_UNAVAILABLE");
    if (currentAttendance.value.version === 0 && currentAttendance.value.state === "AUTOMATED") {
        const result = await coordinateResponse({
            sessionId: SYNTHETIC_ATTENDANCE_SESSION_ID,
            ownerId: user.id,
            chat: SYNTHETIC_ATTENDANCE_JID,
            messageId: SYNTHETIC_ATTENDANCE_MESSAGE_ID,
            text: SYNTHETIC_ATTENDANCE_MESSAGE_TEXT,
            fromMe: false,
            persisted: true,
            notify: true,
            connected: true,
        }, {
            journal,
            enabled: () => false,
            settings: async () => ({
                enabled: false,
                testOnly: true,
                allowedJids: [SYNTHETIC_ATTENDANCE_JID],
                humanChats: [],
            }),
            command: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            commandPrefix: "#",
            autoReply: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            welcome: async () => null,
            generate: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            persistResponse: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            send: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            result: async () => { throw new Error("SYNTHETIC_EXTERNAL_OPERATION_BLOCKED"); },
            audit: () => {},
            humanActive: async () => false,
            notifyHumanReferral: async () => notifyEligibleHandlers(io, session.sessionId),
        });
        if (
            (result !== "human" && result !== "duplicate") ||
            !(await hasHumanReferral(journal, session.sessionId, SYNTHETIC_ATTENDANCE_JID))
        ) {
            throw new Error("SYNTHETIC_REFERRAL_NOT_CREATED");
        }
    }

    return { ok: true as const, jid: SYNTHETIC_ATTENDANCE_JID };
}

// Fetch chat list with cursor-based pagination & search
export async function getChatsStatus(
    sessionId: string,
    limit = CHAT_PAGE_SIZE,
    before?: string,
    search?: string
) {
    const user = await getAuthenticatedUserForAction();
    if (!user) throw new Error("Unauthorized");

    const canAccess = await canAccessSession(user.id, user.role, sessionId);
    if (!canAccess) throw new Error("Forbidden");
    if (isControlledTestMode() && !isControlledWhatsAppTestMode() && controlledWhatsAppTestReadContactJid(sessionId)) {
        const { session, allowedJid } = await verifyControlledWhatsAppReadTarget(sessionId, user.role);
        const attendance = await attendanceService.getAttendance({ userId: user.id, authMethod: "session" }, sessionId, allowedJid);
        if (!attendance.ok) throw new Error("Forbidden");
        const journal = await createControlledWhatsAppTestReadJournal(sessionId);
        const humanReferral = attendance.value.state === "AUTOMATED" && await hasHumanReferral(journal, sessionId, allowedJid);
        const chats = await ChatService.getChatsList(session.id, limit, before, search, [allowedJid], true);
        return chats.map(chat => ({ ...chat, humanReferral }));
    }
    assertAttendanceFixtureScope(sessionId);
    if (isControlledTestMode()) await verifyControlledAttendanceTarget(sessionId);

    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: { id: true }
    });

    if (!session) throw new Error("Session not found");

    const visible = await attendanceService.listVisibleConversations({ userId: user.id, authMethod: "session" }, sessionId);
    if (!visible.ok) throw new Error("Forbidden");
    const journal = await attendanceJournalForSession(sessionId);
    const activeReferralJids = new Set(await listActiveHumanReferrals(
        journal,
        attendanceService,
        { userId: user.id, authMethod: "session" },
        sessionId,
    ));
    const allowedJids = isControlledTestMode()
        ? [controlledAttendanceJid(sessionId)]
        : visible.value.all
            ? undefined
            : [...new Set([...visible.value.jids, ...activeReferralJids])];
    const chats = await ChatService.getChatsList(session.id, limit, before, search, allowedJids, isControlledTestMode());
    return chats.map(chat => ({ ...chat, humanReferral: activeReferralJids.has(chat.jid) }));
}

// Fetch messages for a specific chat with cursor pagination
export async function getChatMessages(
    sessionId: string,
    jid: string,
    limit = 50,
    before?: string
) {
    const user = await getAuthenticatedUserForAction();
    if (!user) throw new Error("Unauthorized");

    const canAccess = await canAccessSession(user.id, user.role, sessionId);
    if (!canAccess) throw new Error("Forbidden");
    if (isControlledTestMode() && !isControlledWhatsAppTestMode() && controlledWhatsAppTestReadContactJid(sessionId)) {
        const { session } = await verifyControlledWhatsAppReadTarget(sessionId, user.role, jid);
        const attendance = await attendanceService.getAttendance({ userId: user.id, authMethod: "session" }, sessionId, jid);
        if (!attendance.ok) throw new Error("Forbidden");
        const { messages, hasMore } = await ChatService.getMessages(session.id, jid, limit, before, true);
        return {
            messages: messages.map(msg => ({
                ...msg,
                timestamp: msg.timestamp instanceof Date ? msg.timestamp.toISOString() : String(msg.timestamp),
            })),
            hasMore,
        };
    }
    assertAttendanceFixtureScope(sessionId, jid);
    if (isControlledTestMode()) await verifyControlledAttendanceTarget(sessionId);

    const session = await prisma.session.findUnique({
        where: { sessionId },
        select: { id: true }
    });

    if (!session) throw new Error("Session not found");

    const attendance = await getVisibleAttendance(user.id, sessionId, jid);
    if (!attendance.ok) throw new Error("Forbidden");
    const { messages, hasMore } = await ChatService.getMessages(session.id, jid, limit, before, isControlledTestMode());

    return {
        messages: messages.map(msg => ({
            ...msg,
            timestamp: msg.timestamp instanceof Date
                ? msg.timestamp.toISOString()
                : String(msg.timestamp)
        })),
        hasMore
    };
}

// Send a basic text message
export async function sendChatMessage(sessionId: string, jid: string, text: string, idempotencyKey: string, quotedMessageId?: string) {
    const user = await getAuthenticatedUserForAction();
    if (!user) throw new Error("Unauthorized");

    const canSend = await canAccessSession(user.id, user.role, sessionId);
    if (!canSend) throw new Error("Forbidden");

    try {
        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: "session" }, sessionId, [jid], idempotencyKey),
            idempotencyKey,
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "text", jid, text, quotedMessageId })),
            controlledTestMessageType: "text",
            journal: await attendanceJournalForSession(sessionId),
            send: () => ChatService.sendTextMessage(sessionId, jid, { text }, undefined, quotedMessageId)
        });
        return { success: true, duplicate: outcome.duplicate };
    } catch (error: unknown) {
        if (error instanceof ManualSendError) throw error;
        throw new Error(`Failed to send message: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
}

// Upload and Send Media
export async function sendMediaMessage(formData: FormData) {
    const user = await getAuthenticatedUserForAction();
    if (!user) throw new Error("Unauthorized");

    const sessionId = formData.get("sessionId") as string;
    const jid = formData.get("jid") as string;
    const file = formData.get("file") as File;
    const type = formData.get("type") as string;
    const caption = formData.get("caption") as string || "";
    const idempotencyKey = formData.get("idempotencyKey") as string;

    if (!sessionId || !jid || !file || !type) {
        throw new Error("Missing required fields");
    }

    const canSend = await canAccessSession(user.id, user.role, sessionId);
    if (!canSend) throw new Error("Forbidden");

    try {
        const buffer = Buffer.from(await file.arrayBuffer());

        const outcome = await sendManuallyOnce({
            sessionId,
            jid,
            beforeSend: () => guardAttendanceSend({ userId: user.id, authMethod: "session" }, sessionId, [jid], idempotencyKey),
            idempotencyKey,
            fingerprint: manualSendFingerprint(JSON.stringify({ kind: "media", jid, type, mimetype: file.type, fileName: file.name, caption }), buffer),
            send: () => ChatService.sendMediaMessage(
                sessionId,
                jid,
                buffer,
                type,
                file.type,
                file.name,
                caption
            )
        });
        return { success: true, duplicate: outcome.duplicate };
    } catch (error: unknown) {
        if (error instanceof ManualSendError) throw error;
        console.error("Media send error:", error);
        throw new Error(`Failed to send media: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
}

    export async function getAttendanceStatus(sessionId: string, jid: string) {
        const user = await getAuthenticatedUserForAction();
        if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
        try {
            if (isControlledTestMode() && !isControlledWhatsAppTestMode() && controlledWhatsAppTestReadContactJid(sessionId)) {
                if (!(await canAccessSession(user.id, user.role, sessionId))) return { ok: false as const, error: "FORBIDDEN" };
                await verifyControlledWhatsAppReadTarget(sessionId, user.role, jid);
                const result = await attendanceService.getAttendance({ userId: user.id, authMethod: "session" }, sessionId, jid);
                if (!result.ok) return result;
                return { ok: true as const, value: { ...attendanceDto(result.value), canSend: false, canManageAttendance: false } };
            }
            const result = await getVisibleAttendance(user.id, sessionId, jid);
            if (!result.ok) return result;
            const sendAuthorization = await attendanceService.authorizeDashboardSend(
                { userId: user.id, authMethod: "session" },
                sessionId,
                jid,
            );
            let intro: {
                status: "pending" | "sent" | "unknown";
                canSend: boolean;
                canRetry?: boolean;
                preview: string;
            } | null = null;
            if (result.value.state === "HUMAN_ACTIVE") {
                try {
                    const journal = await attendanceJournalForSession(sessionId);
                    const record = await readAttendanceIntro(journal, sessionId, jid);
                    if (record) {
                        const canSendIntro =
                            record.assignedUserId === user.id && record.status !== "sent";
                        let canRetry = false;
                        if (record.status === "unknown" && record.assignedUserId === user.id) {
                            const recovery = await readAttendanceIntroRecovery(
                                journal,
                                sessionId,
                                jid,
                                record.attendanceVersion,
                            );
                            canRetry = !recovery || recovery.status === "aborted";
                        }
                        intro = {
                            status: record.status,
                            canSend: canSendIntro,
                            canRetry,
                            preview: attendanceIntroText(attendanceIntroDisplayName(user)),
                        };
                    }
                } catch {
                    intro = null;
                }
            }
            return {
                ok: true as const,
                value: {
                    ...attendanceDto(result.value),
                    canManageAttendance: true,
                    intro,
                    canSend: (!isControlledTestMode() || isControlledWhatsAppTestSession(sessionId))
                        && sendAuthorization.ok
                        && sendAuthorization.value.allowed,
                },
            };
        } catch (error) {
            console.error("getAttendanceStatus error:", error);
            return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
        }
    }

    export async function getAttendanceTransferCandidates(sessionId: string, jid: string) {
        const user = await getAuthenticatedUserForAction();
        if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
        try {
            assertAttendanceFixtureScope(sessionId, jid);
            if (isControlledTestMode()) await verifyControlledAttendanceTarget(sessionId);
            const attendance = await attendanceService.getAttendance(
                { userId: user.id, authMethod: "session" },
                sessionId,
                jid,
            );
            if (!attendance.ok) return attendance;
            if (attendance.value.state !== "HUMAN_ACTIVE") {
                return { ok: true as const, value: [] };
            }

            const session = await prisma.session.findUnique({
                where: { sessionId },
                select: { id: true },
            });
            if (!session) return { ok: false as const, error: "NOT_FOUND" };

            const accesses = await prisma.sessionAccess.findMany({
                where: { sessionId: session.id, canHandle: true, user: { role: "STAFF" } },
                select: { userId: true, user: { select: { name: true } } },
                orderBy: { createdAt: "asc" },
            });
            return {
                ok: true as const,
                value: accesses
                    .filter(access => access.userId !== attendance.value.assignedUserId)
                    .map(access => ({
                        userId: access.userId,
                        name: access.user.name || "Available handler",
                    })),
            };
        } catch {
            return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
        }
    }

    export async function sendAttendanceIntro(sessionId: string, jid: string) {
        const user = await getAuthenticatedUserForAction();
        if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
        const principal = { userId: user.id, authMethod: "session" as const };
        let journal: Awaited<ReturnType<typeof attendanceJournalForSession>> | null = null;
        try {
            assertAttendanceFixtureScope(sessionId, jid);
            journal = await attendanceJournalForSession(sessionId);
            const attendance = await getVisibleAttendance(user.id, sessionId, jid);
            if (!attendance.ok) return attendance;
            if (
                attendance.value.state !== "HUMAN_ACTIVE" ||
                attendance.value.assignedUserId !== user.id
            ) {
                return { ok: false as const, error: "FORBIDDEN" };
            }
            const record = await readAttendanceIntro(journal, sessionId, jid);
            if (!record) return { ok: false as const, error: "INTRO_NOT_PENDING" };
            if (record.assignedUserId !== user.id) {
                return { ok: false as const, error: "FORBIDDEN" };
            }
            if (record.attendanceVersion !== attendance.value.version) {
                return { ok: false as const, error: "INTRO_STALE" };
            }
            if (record.status === "sent") {
                return { ok: true as const, duplicate: true, status: "sent" as const };
            }
            if (record.status === "unknown") {
                return { ok: false as const, error: "SEND_RESULT_UNKNOWN" };
            }
            const idempotencyKey = attendanceIntroIdempotencyKey(
                sessionId,
                jid,
                record.attendanceVersion,
            );
            const text = attendanceIntroText(attendanceIntroDisplayName(user));
            const outcome = await sendManuallyOnce({
                sessionId,
                jid,
                idempotencyKey,
                fingerprint: manualSendFingerprint(
                    JSON.stringify({ kind: "attendance_intro", jid, text }),
                ),
                beforeSend: () => guardAttendanceSend(principal, sessionId, [jid], idempotencyKey),
                send: () => ChatService.sendTextMessage(sessionId, jid, { text }),
                journal: journal ?? undefined,
                controlledTestMessageType: "text",
            });
            await markAttendanceIntroSent(journal, sessionId, jid);
            return { ok: true as const, duplicate: outcome.duplicate, status: "sent" as const };
        } catch (error) {
            if (error instanceof ManualSendError) {
                if (error.code === "SEND_RESULT_UNKNOWN" && journal) {
                    try {
                        await markAttendanceIntroUnknown(journal, sessionId, jid);
                    } catch {
                        // preserve unknown state; attendant reviews manually
                    }
                }
                return { ok: false as const, error: error.code };
            }
            return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
        }
    }

    // Controlled recovery for an intro stuck in "unknown": the operator must
    // explicitly confirm non-delivery and provide an auditable justification.
    // A single retry is allowed per incident, under a derived idempotency key;
    // the original receipt is never modified.
    export async function retryAttendanceIntro(
        sessionId: string,
        jid: string,
        confirmation: { confirmedNotDelivered?: boolean; justification?: string },
    ) {
        const user = await getAuthenticatedUserForAction();
        if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
        const principal = { userId: user.id, authMethod: "session" as const };
        let journal: Awaited<ReturnType<typeof attendanceJournalForSession>> | null = null;
        try {
            assertAttendanceFixtureScope(sessionId, jid);
            journal = await attendanceJournalForSession(sessionId);
            const attendance = await getVisibleAttendance(user.id, sessionId, jid);
            if (!attendance.ok) return attendance;
            if (
                attendance.value.state !== "HUMAN_ACTIVE" ||
                attendance.value.assignedUserId !== user.id
            ) {
                return { ok: false as const, error: "FORBIDDEN" };
            }
            const record = await readAttendanceIntro(journal, sessionId, jid);
            if (!record) return { ok: false as const, error: "INTRO_NOT_FOUND" };
            if (record.assignedUserId !== user.id) {
                return { ok: false as const, error: "FORBIDDEN" };
            }
            if (record.status !== "unknown") {
                return { ok: false as const, error: "INTRO_NOT_UNKNOWN" };
            }
            if (record.attendanceVersion !== attendance.value.version) {
                return { ok: false as const, error: "INTRO_STALE" };
            }
            if (confirmation?.confirmedNotDelivered !== true) {
                return { ok: false as const, error: "CONFIRMATION_REQUIRED" };
            }
            const justification = (confirmation.justification ?? "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 500);
            if (!justification) {
                return { ok: false as const, error: "JUSTIFICATION_REQUIRED" };
            }
            // Block recovery when a confirmed send exists; an in-flight
            // "sending" receipt is also not reconcilable yet. The receipt is
            // scoped to this attendance version's idempotency key.
            const originalKey = attendanceIntroIdempotencyKey(
                sessionId,
                jid,
                record.attendanceVersion,
            );
            const receipt = await journal.read<{ status?: string }>(
                JSON.stringify(["manual_send", sessionId, originalKey]),
            );
            if (receipt?.status === "sent") {
                return { ok: false as const, error: "DELIVERY_CONFIRMED" };
            }
            if (receipt?.status === "sending") {
                return { ok: false as const, error: "SEND_RESULT_UNKNOWN" };
            }
            const retryKey = attendanceIntroRetryIdempotencyKey(
                sessionId,
                jid,
                record.attendanceVersion,
            );
            const claim = await claimAttendanceIntroRecovery(journal, {
                sessionId,
                jid,
                attendanceVersion: record.attendanceVersion,
                attemptedBy: user.id,
                justification,
                idempotencyKey: retryKey,
            });
            if (!claim.claimed) {
                return { ok: false as const, error: "RECOVERY_ALREADY_ATTEMPTED" };
            }
            const text = attendanceIntroText(attendanceIntroDisplayName(user));
            try {
                const outcome = await sendManuallyOnce({
                    sessionId,
                    jid,
                    idempotencyKey: retryKey,
                    fingerprint: manualSendFingerprint(
                        JSON.stringify({ kind: "attendance_intro_retry", jid, text }),
                    ),
                    beforeSend: () => guardAttendanceSend(principal, sessionId, [jid], retryKey),
                    send: () => ChatService.sendTextMessage(sessionId, jid, { text }),
                    journal: journal ?? undefined,
                    controlledTestMessageType: "text",
                });
                await markAttendanceIntroRetrySent(journal, sessionId, jid);
                await resolveAttendanceIntroRecovery(
                    journal,
                    sessionId,
                    jid,
                    record.attendanceVersion,
                    "sent",
                );
                return { ok: true as const, duplicate: outcome.duplicate, status: "sent" as const };
            } catch (retryError) {
                if (retryError instanceof ManualSendError) {
                    // Only an uncertain transport result consumes the recovery
                    // permanently; pre-dispatch failures abort the claim so a
                    // later authorized attempt is still possible.
                    const recoveryStatus =
                        retryError.code === "SEND_RESULT_UNKNOWN" ? "unknown" : "aborted";
                    try {
                        await resolveAttendanceIntroRecovery(
                            journal,
                            sessionId,
                            jid,
                            record.attendanceVersion,
                            recoveryStatus,
                        );
                    } catch {
                        // preserve recovery state; manual review required
                    }
                    return { ok: false as const, error: retryError.code };
                }
                try {
                    await resolveAttendanceIntroRecovery(
                        journal,
                        sessionId,
                        jid,
                        record.attendanceVersion,
                        "unknown",
                    );
                } catch {
                    // preserve recovery state; manual review required
                }
                return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
            }
        } catch (error) {
            if (error instanceof ManualSendError) {
                return { ok: false as const, error: error.code };
            }
            return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
        }
    }

    export async function changeAttendance(
        sessionId: string,
        jid: string,
        type: "assume" | "transfer" | "release",
        expectedVersion: number,
        idempotencyKey: string,
        targetUserId?: string
    ) {
        const user = await getAuthenticatedUserForAction();
        if (!user) return { ok: false as const, error: "AUTHENTICATION_REQUIRED" };
        try {
            assertAttendanceFixtureScope(sessionId, jid);
            requireAttendanceHistoryProvider();
            const principal = { userId: user.id, authMethod: "session" as const };
            const journal = await attendanceJournalForSession(sessionId);
            const session = isControlledTestMode()
                ? await verifyControlledAttendanceTarget(sessionId)
                : await prisma.session.findUnique({ where: { sessionId }, select: { id: true } });
            if (!session) return { ok: false as const, error: "NOT_FOUND" };
            const io = (globalThis as typeof globalThis & { io?: import("socket.io").Server }).io;
            if (isControlledTestMode() && !io) {
                return { ok: false as const, error: "ATTENDANCE_UNAVAILABLE" };
            }
            if (
                !["assume", "transfer", "release"].includes(type) ||
                !Number.isSafeInteger(expectedVersion) ||
                expectedVersion < 0 ||
                typeof idempotencyKey !== "string" ||
                !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey) ||
                (type === "transfer" && (typeof targetUserId !== "string" || !targetUserId.trim()))
            ) {
                return { ok: false as const, error: "INVALID_INPUT" };
            }
            const intent: AttendanceFinalizationIntent = {
                sessionId,
                jid,
                type,
                expectedVersion,
                idempotencyKey,
                actorId: user.id,
                ...(targetUserId ? { targetUserId } : {}),
            };
            const existingFinalization = await readAttendanceFinalizationRecord(journal, intent);
            let finalization = existingFinalization;
            if (!finalization) {
                finalization = await getAttendanceFinalizationRecord(
                    journal,
                    intent,
                    async () => {
                        const previous = await getVisibleAttendance(user.id, sessionId, jid);
                        if (!previous.ok) throw new Error("ATTENDANCE_FORBIDDEN");
                        return previous.value.assignedUserId;
                    },
                );
            }
            const assumeReplayOnly =
                type === "assume" &&
                !(await isSessionOwner(user.id, user.role, sessionId)) &&
                !(await hasHumanReferral(journal, sessionId, jid));
            let result = await changeAttendanceForPrincipal(
                attendanceService,
                principal,
                { sessionId, jid, type, expectedVersion, idempotencyKey, targetUserId },
                {
                    assumeReplayOnly,
                    ...(existingFinalization
                        ? { replayOnly: { sessionDbId: session.id } }
                        : {}),
                },
            );
            if (!result.ok && result.error === "FORBIDDEN" && existingFinalization) {
                result = await changeAttendanceForPrincipal(
                    attendanceService,
                    principal,
                    { sessionId, jid, type, expectedVersion, idempotencyKey, targetUserId },
                    { assumeReplayOnly },
                );
            }
            if (!result.ok) return result;
            if (
                type === "assume" &&
                result.value.state === "HUMAN_ACTIVE" &&
                result.value.assignedUserId === user.id
            ) {
                try {
                    await recordAttendanceIntro(journal, {
                        sessionId,
                        jid,
                        assignedUserId: user.id,
                        attendanceVersion: result.value.version,
                    });
                } catch (introError) {
                    console.error("Attendance intro record failed:", introError);
                }
            }
            await finalizeAttendanceCommand(finalization, {
                journal,
                removeConversationRoom: assignedUserId =>
                    removeAttendanceConversationRoom(io, sessionId, jid, assignedUserId),
                emitUpdate: userIds =>
                    emitAttendanceUpdate(io, sessionId, { type: "state", jid }, userIds),
                notifyEligibleHandlers: () => notifyEligibleHandlers(io, sessionId),
            });
            return result;
        } catch (error) {
            console.error("changeAttendance error:", error);
            return { ok: false as const, error: error instanceof Error && error.message === "ATTENDANCE_HISTORY_KEY_UNAVAILABLE"
                ? "ATTENDANCE_HISTORY_KEY_UNAVAILABLE" : "ATTENDANCE_UNAVAILABLE" };
        }
}
