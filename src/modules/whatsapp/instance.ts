import makeWASocket, {
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    WASocket,
    ConnectionState
} from "@whiskeysockets/baileys";
import { prisma } from "@/lib/prisma";
import {
    createPrismaAuthState,
    markSessionLoggedOut,
    observeCredentialsUpdate,
} from "./auth/usePrismaAuthState";
import { Server } from "socket.io";
import pino from "pino";
import { bindSessionStore } from "./store";
import { syncGroups } from "./store/groups";
import { bindContactSync } from "./store/contacts";
import { bindPpGuard } from "./store/ppguard";
import { antispam } from "./antispam";
import { logger } from "@/lib/logger";
import {
    assertControlledWhatsAppTestRecipient,
    assertOperationalMode,
    isControlledTestMode,
    isIsolatedDevMode,
    isControlledWhatsAppTestAccount,
    isControlledWhatsAppTestSession,
    isControlledWhatsAppTestStartSession,
    assertIsolatedDevContent,
    isIsolatedDevAccount,
} from "@/lib/runtime-mode";

const MAX_RECONNECT_ATTEMPTS = 3;

function isTextOnlyWhatsAppContent(content: unknown): content is { text: string } {
    return typeof content === "object"
        && content !== null
        && "text" in content
        && typeof content.text === "string"
        && Object.keys(content).every(key => key === "text");
}

export class WhatsAppInstance {
    socket: WASocket | null = null;
    qr: string | null = null;
    rq: string | null = null;
    status: string = "DISCONNECTED";
    sessionId: string;
    userId: string;
    io: Server;
    config: any = {};
    startTime: Date | null = null;
    pairingCode: string | null = null;
    private sessionGenerationId: string | null = null;
    private lifecycle = 0;
    private initPromise: Promise<void> | null = null;
    private connectionUpdates = new Set<Promise<void>>();

    isStopped: boolean = false;
    private reconnectCount: number = 0;
    /** Called when instance auto-stops or logs out — lets manager remove it from Map */
    onRemovedFromManager: (() => void) | null = null;

    constructor(sessionId: string, userId: string, io: Server) {
        this.sessionId = sessionId;
        this.userId = userId;
        this.io = io;
    }

    init(): Promise<void> {
        if (this.initPromise) return this.initPromise;
        const pending = this.initialize();
        this.initPromise = pending;
        void pending.then(
            () => { if (this.initPromise === pending) this.initPromise = null; },
            () => { if (this.initPromise === pending) this.initPromise = null; },
        );
        return pending;
    }

    private async initialize() {
        const lifecycle = this.lifecycle;
        const cancelled = () => this.isStopped || this.lifecycle !== lifecycle;
        if (cancelled()) return;
        if (isIsolatedDevMode() || !isControlledTestMode()) {
            assertOperationalMode("startWhatsAppSession", this.sessionId);
        }
        if (isControlledTestMode() && !isControlledWhatsAppTestStartSession(this.sessionId)) {
            throw new Error("CONTROLLED_TEST_MODE:whatsapp-session-not-approved");
        }
        const sessionData = await prisma.session.findUnique({
            where: { sessionId: this.sessionId },
            include: { botConfig: true }
        });
        if (cancelled()) return;
        if (!sessionData) {
            logger.warn("Instance", `Session ${this.sessionId} not found in DB, aborting init`);
            return;
        }
        if (this.sessionGenerationId && this.sessionGenerationId !== sessionData.id) {
            logger.warn("Instance", `Session ${this.sessionId} was replaced; aborting stale init`);
            this.onRemovedFromManager?.();
            return;
        }
        const sessionGenerationId = sessionData.id;
        this.sessionGenerationId = sessionGenerationId;
        this.config = sessionData?.config || {};
        const botConfig = (sessionData as any)?.botConfig;
        const controlledWhatsAppTest = isControlledWhatsAppTestSession(this.sessionId);

        const { state, saveCreds } = await createPrismaAuthState(
            this.sessionId,
            prisma,
            sessionGenerationId,
        );
        if (cancelled()) return;
        const { version } = await fetchLatestBaileysVersion();
        if (cancelled()) return;

        this.socket = makeWASocket({
            version,
            logger: pino({ level: process.env.BAILEYS_LOG_LEVEL || "error" }) as any,
            printQRInTerminal: false,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: process.env.BAILEYS_LOG_LEVEL || "error" }) as any),
            },
            browser: ["Ubuntu", "Chrome", "20.0.04"],
            markOnlineOnConnect: controlledWhatsAppTest || isIsolatedDevMode() ? false : botConfig?.alwaysOnline ?? true,
            syncFullHistory: !controlledWhatsAppTest && !isIsolatedDevMode(),
        });

        // Apply Anti-Spam Wrapper to sendMessage
        const guardedSocket = this.socket;
        const originalSendMessage = guardedSocket.sendMessage.bind(guardedSocket);
        const sessionId = this.sessionId;
        const isolatedConnected = () => this.socket === guardedSocket && this.status === "CONNECTED" && !this.isStopped;
        guardedSocket.sendMessage = async (jid, content, options) => {
            const startedIsolated = isIsolatedDevMode();
            if (isControlledTestMode()) {
                if (
                    !isolatedConnected()
                    || !isControlledWhatsAppTestAccount(sessionId, guardedSocket.user?.id)
                ) {
                    throw new Error("TF02_TEST_ACCOUNT_NOT_CONNECTED");
                }
                assertControlledWhatsAppTestRecipient(sessionId, jid);
                if (!isTextOnlyWhatsAppContent(content)) {
                    throw new Error("TF02_TEST_TEXT_ONLY");
                }
            }
            assertIsolatedDevContent(jid, content, options, isolatedConnected(), guardedSocket.user?.id);
            await antispam.enqueue(sessionId, jid, content);
            if (startedIsolated && !isIsolatedDevMode()) throw new Error("ISOLATED_DEV_CONTENT_BLOCKED");
            assertIsolatedDevContent(jid, content, options, isolatedConnected(), guardedSocket.user?.id);
            if (isControlledTestMode()) {
                if (!isolatedConnected() || !isControlledWhatsAppTestAccount(sessionId, guardedSocket.user?.id)) {
                    throw new Error("TF02_TEST_ACCOUNT_NOT_CONNECTED");
                }
                assertControlledWhatsAppTestRecipient(sessionId, jid);
                if (!isTextOnlyWhatsAppContent(content)) throw new Error("TF02_TEST_TEXT_ONLY");
            }
            return originalSendMessage(jid, content, options);
        };
        if (typeof guardedSocket.relayMessage === "function") {
            const originalRelayMessage = guardedSocket.relayMessage.bind(guardedSocket);
            guardedSocket.relayMessage = async (...args) => {
                if (isIsolatedDevMode()) throw new Error("ISOLATED_DEV_RELAY_BLOCKED");
                return originalRelayMessage(...args);
            };
        }

        // Bind Store for DB Sync
        bindSessionStore(this.socket, this.sessionId, this.io, {}, isolatedConnected);

        // Bind Contact Sync
        if (!controlledWhatsAppTest && !isIsolatedDevMode()) {
            bindContactSync(this.socket, this.sessionId);
        }

        const socket = this.socket;
        if (!socket) throw new Error("WhatsApp socket initialization failed");
        socket.ev.on("creds.update", observeCredentialsUpdate(saveCreds, error => {
            logger.error("Auth", "AuthState persistence failed; stopping WhatsApp session:", error);
            if (this.socket !== socket) return;
            this.isStopped = true;
            try {
                socket.end(new Error("AUTH_STATE_PERSISTENCE_FAILED"));
            } catch (stopError) {
                logger.error("Auth", "Could not stop WhatsApp after AuthState persistence failure:", stopError);
            }
        }));

        socket.ev.on("connection.update", (update) => {
            if (this.socket !== socket) return;
            const pending = this.handleConnectionUpdate(update, socket);
            this.connectionUpdates.add(pending);
            void pending.finally(() => this.connectionUpdates.delete(pending));
        });
    }

    async handleConnectionUpdate(update: Partial<ConnectionState>, socket: WASocket) {
        const { connection, lastDisconnect, qr } = update;
        const current = () => this.socket === socket;

        try {
            const generationId = this.sessionGenerationId;
            if (!generationId || !current()) return;
            const session = await prisma.session.findUnique({
                where: { sessionId: this.sessionId },
                select: { id: true },
            });
            if (!current() || session?.id !== generationId) return;
            if (qr) {
                if (this.isStopped) return;
                // Reset reconnect count on new QR (user is re-scanning)
                this.reconnectCount = 0;
                this.qr = qr;
                this.status = "SCAN_QR";

                this.io?.to(this.sessionId).emit("connection.update", { status: this.status, qr });

                await prisma.session.updateMany({
                    where: { id: generationId, sessionId: this.sessionId },
                    data: { qr, status: "SCAN_QR" }
                });
                if (!current()) return;
            }

            if (connection === "close") {
                const code = (lastDisconnect?.error as any)?.output?.statusCode;
                const isLoggedOut = code === DisconnectReason.loggedOut;

                if (isLoggedOut) {
                    // Logged out: stop permanently, remove from memory
                    this.status = "LOGGED_OUT";
                    this.socket = null;
                    this.config = {};
                    this.io?.to(this.sessionId).emit("connection.update", { status: "LOGGED_OUT", qr: null });

                    logger.info("Instance", `Session ${this.sessionId} logged out. Deleting credentials...`);
                    if (this.sessionGenerationId) {
                        try {
                            await markSessionLoggedOut(this.sessionId, this.sessionGenerationId);
                            logger.success("Instance", `Session ${this.sessionId} credentials deleted.`);
                        } catch (error) {
                            logger.error("Instance", `Could not clear credentials for session ${this.sessionId}:`, error);
                        }
                    }

                    // Remove from memory manager
                    this.onRemovedFromManager?.();
                    return;
                }

                if (this.isStopped) {
                    // Explicitly stopped: preserve creds for restart
                    this.status = "STOPPED";
                    this.socket = null;
                    this.reconnectCount = 0;
                    const result = await prisma.session.updateMany({
                        where: { id: generationId, sessionId: this.sessionId },
                        data: { status: "STOPPED", qr: null }
                    }).catch(() => null);
                    if (result?.count === 1) {
                        this.io?.to(this.sessionId).emit("connection.update", { status: "STOPPED", qr: null });
                    }
                    logger.warn("Instance", `Session ${this.sessionId} stopped. Credentials preserved.`);

                    // Remove from memory manager
                    this.onRemovedFromManager?.();
                    return;
                }

                // Unexpected disconnect: retry with limit
                this.reconnectCount++;
                const remaining = MAX_RECONNECT_ATTEMPTS - this.reconnectCount + 1;

                if (remaining > 0) {
                    this.status = "DISCONNECTED";
                    this.io?.to(this.sessionId).emit("connection.update", { status: "DISCONNECTED", qr: null });
                    await prisma.session.updateMany({
                        where: { id: generationId, sessionId: this.sessionId },
                        data: { status: "DISCONNECTED", qr: null }
                    }).catch(() => {});
                    if (!current() || this.isStopped) return;

                    logger.warn("Instance",
                        `Session ${this.sessionId} disconnected. Reconnecting (${this.reconnectCount}/${MAX_RECONNECT_ATTEMPTS})...`
                    );
                    setTimeout(() => {
                        if (!this.isStopped) this.init();
                    }, 3000);
                } else {
                    // Max retries exceeded — auto-stop
                    this.status = "STOPPED";
                    this.socket = null;
                    this.reconnectCount = 0;
                    this.isStopped = true; // prevent further retries
                    this.io?.to(this.sessionId).emit("connection.update", { status: "STOPPED", qr: null });

                    await prisma.session.updateMany({
                        where: { id: generationId, sessionId: this.sessionId },
                        data: { status: "STOPPED", qr: null }
                    }).catch(() => {});
                    logger.error("Instance",
                        `Session ${this.sessionId} max reconnects (${MAX_RECONNECT_ATTEMPTS}) reached. Auto-stopped.`
                    );

                    // Remove from memory manager
                    this.onRemovedFromManager?.();
                }
            }

            if (connection === "open") {
                if (
                    (isControlledWhatsAppTestSession(this.sessionId)
                    && !isControlledWhatsAppTestAccount(this.sessionId, this.socket?.user?.id))
                    || (isIsolatedDevMode() && !isIsolatedDevAccount(this.socket?.user?.id))
                ) {
                    this.isStopped = true;
                    this.status = "STOPPED";
                    this.qr = null;
                    this.io?.to(this.sessionId).emit("connection.update", { status: "STOPPED", qr: null });
                    this.socket?.end(new Error("TF02_TEST_ACCOUNT_MISMATCH"));
                    this.socket = null;
                    await prisma.session.updateMany({
                        where: { id: generationId, sessionId: this.sessionId },
                        data: { status: "STOPPED", qr: null }
                    });
                    logger.warn("Instance", "Controlled WhatsApp test stopped: connected account did not match the approved test account.");
                    return;
                }

                // Connected — reset reconnect count
                this.reconnectCount = 0;
                this.isStopped = false;
                this.status = "CONNECTED";
                this.qr = null;
                this.startTime = new Date();

                this.io?.to(this.sessionId).emit("connection.update", { status: "CONNECTED", qr: null });

                if (!isControlledWhatsAppTestSession(this.sessionId) && !isIsolatedDevMode()) {
                    try {
                        await syncGroups(this.socket as WASocket, this.sessionId);
                    } catch (e) {
                        logger.error("Instance", "Group sync failed:", e);
                    }

                    if (!current() || this.isStopped) return;
                    bindPpGuard(socket, this.sessionId);
                }

                if (!current() || this.isStopped) return;
                await prisma.session.updateMany({
                    where: { id: generationId, sessionId: this.sessionId },
                    data: { status: "CONNECTED", qr: null }
                });

                logger.success("Instance", `Session ${this.sessionId} connected and synced successfully`);
            }
        } catch (error: any) {
            if (error.code === 'P2025') {
                logger.warn("Instance", `Session ${this.sessionId} record not found during update. Stopping.`);
                this.socket?.end(undefined);
                this.socket = null;
            } else {
                logger.error("Instance", "Error in handleConnectionUpdate:", error);
            }
        }
    }

    async requestPairingCode(phoneNumber: string) {
        assertOperationalMode("requestWhatsAppPairingCode", this.sessionId);
        if (!this.socket) {
            throw new Error("Socket not initialized");
        }

        try {
            const cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
            if (!cleanNumber) throw new Error("Invalid phone number");

            const code = await this.socket.requestPairingCode(cleanNumber);
            this.pairingCode = code;
            this.status = "SCAN_QR";

            this.io?.to(this.sessionId).emit("connection.update", {
                status: this.status,
                qr: this.qr,
                pairingCode: code
            });

            return code;
        } catch (error) {
            logger.error("Instance", "Pairing code error:", error);
            throw error;
        }
    }

    /** Clean shutdown without triggering reconnect */
    async shutdown() {
        this.isStopped = true;
        this.lifecycle++;
        const socket = this.socket;
        this.socket = null;
        socket?.end(undefined);
        this.reconnectCount = 0;
        await Promise.all(this.connectionUpdates);
    }
}
