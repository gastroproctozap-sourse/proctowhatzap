import { prisma } from "@/lib/prisma";
import { WhatsAppInstance } from "./instance";
import { Server } from "socket.io";
import { logger } from "@/lib/logger";
import {
    assertOperationalMode,
    controlledWhatsAppTestContactJid,
    isControlledTestMode,
    isControlledWhatsAppTestMode,
    isControlledWhatsAppTestSession,
    isTf02TestSessionId,
    TF02_FRESH_TEST_SESSION_ID,
    TF02_SECOND_FRESH_TEST_SESSION_ID,
    TF02_TEST_SESSION_ID,
    isIsolatedDevMode,
    isolatedDevContactJid,
} from "@/lib/runtime-mode";

export class WhatsAppManager {
    private static instance: WhatsAppManager;
    private sessions: Map<string, WhatsAppInstance> = new Map();
    private stopSequence = 0;
    private stoppedAt = new Map<string, number>();
    private pendingStops = new Map<string, Promise<void>>();
    public io: Server | null = null;

    private constructor() {}

    public static getInstance(): WhatsAppManager {
        if (!WhatsAppManager.instance) {
            WhatsAppManager.instance = new WhatsAppManager();
        }
        return WhatsAppManager.instance;
    }

    setup(io: Server) {
        this.io = io;
    }

    async loadSessions() {
        assertOperationalMode("loadWhatsAppSessions");
        if (!this.io) throw new Error("Socket.IO not initialized in WhatsAppManager");
        const sequence = this.stopSequence;
        const sessions = await prisma.session.findMany({
            where: {
                status: { notIn: ["LOGGED_OUT", "STOPPED"] }
            },
            select: { sessionId: true, userId: true, status: true }
        });

        let started = 0;
        for (const session of sessions) {
            // Only auto-init sessions that were CONNECTED before (have auth creds)
            const authCount = await prisma.authState.count({
                where: { sessionId: session.sessionId }
            });
            if ((this.stoppedAt.get(session.sessionId) || 0) > sequence) continue;
            if (authCount === 0) {
                // No credentials — session was created but never connected
                // Set to STOPPED so it doesn't spam reconnect
                await prisma.session.update({
                    where: { sessionId: session.sessionId },
                    data: { status: "STOPPED" }
                }).catch(() => {});
                continue;
            }

            const instance = new WhatsAppInstance(session.sessionId, session.userId, this.io);
            instance.onRemovedFromManager = () => this.removeInstance(session.sessionId, instance);
            this.sessions.set(session.sessionId, instance);
            await instance.init();
            started++;
        }
        logger.success("Manager", `Loaded ${started} sessions (${sessions.length - started} idle skipped).`);
    }

    async createSession(userId: string, name: string, customSessionId?: string) {
        if (!this.io && (global as any).io) {
            this.io = (global as any).io;
        }

        if (!this.io) {
            logger.error("Manager", "Socket.IO not initialized in WhatsAppManager");
            throw new Error("Socket.IO not initialized");
        }

        if (isControlledTestMode() && !isControlledWhatsAppTestMode()) {
            throw new Error("CONTROLLED_TEST_MODE:whatsapp-session-creation");
        }
        if (
            isControlledTestMode()
            && customSessionId !== undefined
            && !isTf02TestSessionId(customSessionId)
        ) {
            throw new Error("TF02_TEST_SESSION_SCOPE");
        }

        const sessionId = isControlledTestMode()
            ? customSessionId || TF02_TEST_SESSION_ID
            : customSessionId || Math.random().toString(36).substring(7);
        if (isControlledWhatsAppTestSession(sessionId)) {
            const existing = await prisma.session.findUnique({
                where: { sessionId },
                select: { id: true },
            });
            if (existing) throw new Error("TF02_TEST_SESSION_ALREADY_EXISTS");
            const existingAuthState = await prisma.authState.count({
                where: { sessionId },
            });
            if (existingAuthState > 0) {
                throw new Error("TF02_TEST_SESSION_AUTH_STATE_EXISTS");
            }
        }

        const contactJid = controlledWhatsAppTestContactJid(sessionId);
        const isolated = isIsolatedDevMode();
        const isolatedContact = isolated ? isolatedDevContactJid() : null;
        const testSessionName = sessionId === TF02_FRESH_TEST_SESSION_ID
            ? "TF-02 WhatsApp test (fresh session)"
            : sessionId === TF02_SECOND_FRESH_TEST_SESSION_ID
                ? "TF-02 WhatsApp test (fresh session 2)"
                : "TF-02 WhatsApp test";

        const session = await prisma.$transaction(async tx => {
            const created = await tx.session.create({
                data: {
                    userId,
                    name: contactJid ? testSessionName : name,
                    sessionId,
                    status: "STOPPED", // Default: stopped, user must click Start
                    ...(contactJid || isolated
                        ? {
                            config: {
                                aiWhatsapp: {
                                    enabled: Boolean(contactJid || isolatedContact),
                                    testOnly: true,
                                    allowedJids: contactJid || isolatedContact ? [contactJid || isolatedContact] : [],
                                    humanChats: [],
                                },
                            },
                        }
                        : {}),
                    botConfig: {
                        create: {
                            enabled: !contactJid && !isolated,
                            botMode: "OWNER",
                            autoReplyMode: "ALL"
                        }
                    }
                }
            });
            // The inserted session row serializes this check with generation-locked AuthState writes.
            if (await tx.authState.count({ where: { sessionId } }) > 0) {
                throw new Error(isControlledWhatsAppTestSession(sessionId)
                    ? "TF02_TEST_SESSION_AUTH_STATE_EXISTS"
                    : "SESSION_AUTH_STATE_EXISTS");
            }
            return created;
        });

        // Don't init socket — user clicks Start manually
        logger.info("Manager", `Session ${sessionId} created (STOPPED). User must click Start to connect.`);
        return session;
    }

    public getInstance(sessionId: string) {
        // No operational mode check for getInstance - allow read access for monitoring
        // Write operations (start, stop, delete) still protected by assertOperationalMode
        return this.sessions.get(sessionId);
    }

    /** Remove instance from memory manager (cleanup after stop/logout) */
    public removeInstance(sessionId: string, expectedInstance?: WhatsAppInstance) {
        const inst = this.sessions.get(sessionId);
        if (inst && (!expectedInstance || inst === expectedInstance)) {
            logger.info("Manager", `Removing session ${sessionId} from memory.`);
            this.sessions.delete(sessionId);
        }
    }

    async deleteSession(sessionId: string) {
        assertOperationalMode("deleteWhatsAppSession", sessionId);
        const instance = this.sessions.get(sessionId);
        if (instance) {
            await instance.shutdown();
            this.sessions.delete(sessionId);
        }
        await prisma.session.delete({ where: { sessionId } });
    }

    stopSession(sessionId: string): Promise<void> {
        assertOperationalMode("stopWhatsAppSession", sessionId);
        const previous = this.pendingStops.get(sessionId);
        this.stoppedAt.set(sessionId, ++this.stopSequence);
        const instance = this.sessions.get(sessionId);
        const shutdown = instance?.shutdown();
        const stopping = this.finishStopSession(sessionId, instance, shutdown, previous);
        this.pendingStops.set(sessionId, stopping);
        void stopping.then(
            () => { if (this.pendingStops.get(sessionId) === stopping) this.pendingStops.delete(sessionId); },
            () => { if (this.pendingStops.get(sessionId) === stopping) this.pendingStops.delete(sessionId); },
        );
        return stopping;
    }

    private async finishStopSession(
        sessionId: string,
        instance: WhatsAppInstance | undefined,
        shutdown: Promise<void> | undefined,
        previous: Promise<void> | undefined,
    ) {
        await shutdown;
        if (previous) await previous;
        const session = await prisma.session.findUnique({
            where: { sessionId },
            select: { id: true, status: true },
        });
        if (!session) throw new Error("Session not found");
        if (instance) {
            instance.status = "STOPPED";
            this.removeInstance(sessionId, instance);
        }
        if (session.status === "LOGGED_OUT") return;
        const result = await prisma.session.updateMany({
            where: { id: session.id, sessionId, status: { notIn: ["DELETING", "LOGGED_OUT"] } },
            data: { status: "STOPPED", qr: null },
        });
        if (result.count !== 1) throw new Error("Session changed while stopping");
        this.io?.to(sessionId).emit("connection.update", { status: "STOPPED", qr: null });
    }

    async startSession(sessionId: string) {
        assertOperationalMode("startWhatsAppSession", sessionId);
        let pendingStop = this.pendingStops.get(sessionId);
        while (pendingStop) {
            await pendingStop;
            pendingStop = this.pendingStops.get(sessionId);
        }
        const sequence = this.stoppedAt.get(sessionId) || 0;
        // If already running, do nothing
        const existingInstance = this.sessions.get(sessionId);
        if (existingInstance && existingInstance.status === "CONNECTED") {
            return;
        }

        const session = await prisma.session.findUnique({ where: { sessionId } });
        if ((this.stoppedAt.get(sessionId) || 0) !== sequence) return;
        if (!session) throw new Error("Session not found");

        // Create fresh instance
        let instance = this.sessions.get(sessionId);
        if (!instance) {
            instance = new WhatsAppInstance(sessionId, session.userId, this.io!);
            instance.onRemovedFromManager = () => this.removeInstance(sessionId, instance);
            this.sessions.set(sessionId, instance);
        } else {
            // Reset stopped flag for retry
            instance.isStopped = false;
        }

        await instance.init();
    }

    async restartSession(sessionId: string) {
        assertOperationalMode("restartWhatsAppSession", sessionId);
        await this.stopSession(sessionId);
        await new Promise(resolve => setTimeout(resolve, 1000));
        await this.startSession(sessionId);
    }

    async requestPairingCode(sessionId: string, phoneNumber: string) {
        assertOperationalMode("requestWhatsAppPairingCode", sessionId);
        const instance = this.sessions.get(sessionId);
        if (!instance) throw new Error("Instance not found or not running");
        return await instance.requestPairingCode(phoneNumber);
    }
}

const globalForWhatsapp = global as unknown as { waManager: WhatsAppManager };

export const waManager = globalForWhatsapp.waManager || WhatsAppManager.getInstance();

globalForWhatsapp.waManager = waManager;
