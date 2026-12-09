import cron from "node-cron";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { prisma } from "@/lib/prisma";
import { waManager } from "@/modules/whatsapp/manager";
import { getNextCronOccurrence } from "@/lib/scheduler-time";
import { resolveSchedulerTimezone } from "@/lib/scheduler-timezone";
import { logger } from "./logger";
import { storeConfigured } from "./supabase/store";
import { scheduledMessageState } from "./supabase/scheduled-message-state";
import { attendanceService, requireAttendanceHistoryProvider } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { attendanceBlocksAutomation } from "@/modules/whatsapp/ai/attendance-read-gate";
import { isScheduledSendingEnabled } from "@/lib/runtime-mode";
import {
  defaultInactivityDeps,
  isInactivityClose,
  isInactivityWarn,
  reconcileInactivityCycles,
  runInactivityClose,
  warnRowIsStale,
  INACTIVITY_CLOSE_AFTER_MS,
  type InactivityMessage,
} from "./clinic/inactivity-service";
import { defaultCampaignDeps } from "./clinic/campaign-deps";
import { runCampaignDispatcher } from "./clinic/campaign-service";

// Transmissão em massa: dispatcher roda no máximo a cada 5 minutos —
// as regras de janela/horário/dias/intervalo ficam no próprio serviço.
let lastCampaignDispatchAt = 0;
const CAMPAIGN_DISPATCH_INTERVAL_MS = 5 * 60_000;

export function initScheduler() {
    if (!isScheduledSendingEnabled()) {
        logger.info("Cron", "Scheduler disabled.");
        return;
    }

    // Run every minute
    cron.schedule("* * * * *", async () => {
        if (!isScheduledSendingEnabled()) return;
        try {
            if (!storeConfigured()) {
                logger.error("Cron", "Scheduler paused: Supabase persistence is not configured.");
                return;
            }

            const now = new Date();

            const interruptedMessages = await prisma.scheduledMessage.findMany({
                where: { status: "PROCESSING" },
                select: { id: true }
            });
            for (const msg of interruptedMessages) {
                try {
                    const state = await scheduledMessageState.claim(msg.id, false);
                    if (state.status === "UNKNOWN_REVIEW" || state.status === "UNTRACKED_REVIEW" || state.status === "FAILED") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "FAILED" }
                        });
                    } else if (state.status === "SENT") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "SENT" }
                        });
                    } else if (state.status === "PENDING") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "PENDING" }
                        });
                    }
                } catch (error) {
                    logger.error("Cron", `Could not reconcile interrupted message ${msg.id}`, error);
                }
            }
            
            // Reconciliação de ciclos órfãos de inatividade: aviso SENT sem
            // linha de fechamento (crash entre envio e agendamento). Roda
            // em TODO tick — inclusive sem mensagens pendentes — e é
            // idempotente: usa o timestamp real do eco persistido e tenta
            // de novo no próximo tick se o eco ainda não existir.
            const inactivityDeps = defaultInactivityDeps();
            try {
                const reconciled = await reconcileInactivityCycles(inactivityDeps);
                if (reconciled.created) {
                    logger.info("Cron", `Inactivity reconciliation: ${reconciled.created} close row(s) created (${reconciled.scanned} warn(s) scanned)`);
                }
            } catch (reconcileError) {
                logger.error("Cron", "Inactivity reconciliation failed", reconcileError);
            }

            // Transmissão em massa (Campanha consulta / Campanha Exames):
            // coleta elegíveis no modo AUTO e dispara envios devidos.
            // Independente de haver mensagens agendadas pendentes.
            const nowMs = Date.now();
            if (nowMs - lastCampaignDispatchAt >= CAMPAIGN_DISPATCH_INTERVAL_MS) {
                lastCampaignDispatchAt = nowMs;
                const campaignDeps = defaultCampaignDeps();
                if (campaignDeps) {
                    await runCampaignDispatcher(campaignDeps).catch(e =>
                        logger.error("Cron", "Campaign dispatcher failed", e)
                    );
                }
            }

            // Fetch pending messages due for sending
            const pendingMessages = await prisma.scheduledMessage.findMany({
                where: {
                    status: "PENDING",
                    sendAt: {
                        lte: now
                    }
                },
                include: {
                    session: true
                }
            });

            if (pendingMessages.length === 0) return;

            const systemConfig = await prisma.systemConfig.findUnique({ where: { id: "default" } });
            const systemTimezone = resolveSchedulerTimezone(systemConfig?.timezone);

            // Only log if we're actually processing things to reduce noise
            logger.info("Cron", `Found ${pendingMessages.length} messages to send`);

            for (const msg of pendingMessages) {
                if (!isScheduledSendingEnabled()) return;
                const instance = waManager.getInstance(msg.session.sessionId);

                if (!instance || !instance.socket) {
                    logger.warn("Cron", `Session ${msg.session.sessionId} not connected. Skipping.`);
                    // Optionally mark as FAILED or retry later
                    // keeping PENDING will define behavior (retry next minute)
                    // But if session is dead for long time, it piles up.
                    // Let's keep it PENDING for now.
                    continue;
                }

                // Aviso de inatividade obsoleto: se o paciente escreveu depois
                // que a linha foi criada, o ciclo já foi substituído — cancela
                // sem consumir claim do ledger.
                if (isInactivityWarn(msg.mediaType)) {
                    try {
                        if (await warnRowIsStale(inactivityDeps, msg as InactivityMessage)) {
                            await prisma.scheduledMessage.updateMany({
                                where: { id: msg.id, status: "PENDING" },
                                data: { status: "CANCELLED" }
                            });
                            logger.info("Cron", `Inactivity warn ${msg.id} cancelled (newer inbound)`);
                            continue;
                        }
                    } catch (error) {
                        logger.error("Cron", `Inactivity stale check failed for ${msg.id}; send skipped`, error);
                        continue;
                    }
                }

                const claim = await prisma.scheduledMessage.updateMany({
                    where: { id: msg.id, status: "PENDING" },
                    data: { status: "PROCESSING" }
                });
                if (claim.count === 0) continue;

                let stateClaim;
                try {
                    stateClaim = await scheduledMessageState.claim(msg.id, true);
                } catch (error) {
                    await prisma.scheduledMessage.updateMany({
                        where: { id: msg.id, status: "PROCESSING" },
                        data: { status: "PENDING" }
                    });
                    logger.error("Cron", `Could not claim persistent state for ${msg.id}; send skipped`, error);
                    continue;
                }

                if (!stateClaim.claimed) {
                    if (stateClaim.status === "SENT") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "SENT" }
                        });
                    } else if (stateClaim.status === "PENDING") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "PENDING" }
                        });
                    } else if (stateClaim.status === "FAILED" || stateClaim.status === "UNKNOWN_REVIEW" || stateClaim.status === "UNTRACKED_REVIEW") {
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "FAILED" }
                        });
                    }
                    continue;
                }

                // Linha de encerramento por inatividade: não é mensagem —
                // executa a avaliação de fechamento (idempotente via ledger).
                if (isInactivityClose(msg.mediaType)) {
                    try {
                        await runInactivityClose(inactivityDeps, msg as InactivityMessage);
                        const finished = await scheduledMessageState.finish(msg.id, stateClaim.attempt_count, "SENT");
                        if (!finished) throw new Error("SCHEDULER_CLAIM_FENCED");
                        await prisma.scheduledMessage.update({ where: { id: msg.id }, data: { status: "SENT" } });
                    } catch (error) {
                        logger.error("Cron", `Inactivity close failed for ${msg.id}`, error);
                        try {
                            await scheduledMessageState.finish(msg.id, stateClaim.attempt_count, "FAILED", "INACTIVITY_CLOSE_ERROR");
                        } catch (stateError) {
                            logger.error("Cron", `Could not persist inactivity close failure for ${msg.id}`, stateError);
                        }
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "FAILED" }
                        });
                    }
                    continue;
                }

                let sendAttempted = false;
                let sent = false;
                let nextDate: Date | null = null;
                try {
                    if (msg.cronExpression) {
                        // Validate recurrence before sending so invalid expressions cannot send without a next run.
                        getNextCronOccurrence(msg.cronExpression, systemTimezone, now);
                    }

                    requireAttendanceHistoryProvider();
                    const attendanceBlocked = await attendanceBlocksAutomation(
                        attendanceService,
                        { userId: msg.session.userId, authMethod: "session" },
                        msg.session.sessionId,
                        msg.jid,
                    );
                    if (attendanceBlocked || !isScheduledSendingEnabled()) {
                        // Aviso/fechamento de inatividade nunca fura atendimento
                        // humano: a linha morre como CANCELLED em vez de ficar
                        // PENDING tentando enviar depois que o humano assumir.
                        if (isInactivityWarn(msg.mediaType) || isInactivityClose(msg.mediaType)) {
                            await prisma.scheduledMessage.updateMany({
                                where: { id: msg.id, status: "PROCESSING" },
                                data: { status: "CANCELLED" }
                            });
                            try {
                                await scheduledMessageState.finish(msg.id, stateClaim.attempt_count, "FAILED", "HUMAN_TAKEOVER");
                            } catch (stateError) {
                                logger.error("Cron", `Could not persist inactivity cancellation for ${msg.id}`, stateError);
                            }
                            logger.info("Cron", `Inactivity message ${msg.id} cancelled (human takeover)`);
                            continue;
                        }
                        try {
                            const released = await scheduledMessageState.finish(
                                msg.id,
                                stateClaim.attempt_count,
                                "PENDING",
                            );
                            if (!released) {
                                logger.error("Cron", `Deferred claim could not be released for ${msg.id}`);
                                continue;
                            }
                            await prisma.scheduledMessage.updateMany({
                                where: { id: msg.id, status: "PROCESSING" },
                                data: { status: "PENDING" }
                            });
                        } catch (error) {
                            logger.error("Cron", `Could not reconcile deferred claim for ${msg.id}`, error);
                            continue;
                        }
                        logger.info("Cron", `Scheduled message ${msg.id} deferred`);
                        continue;
                    }

                    logger.info("Cron", `Sending to ${msg.jid}`);

                    if (msg.mediaUrl) {
                        const type = msg.mediaType || "document";
                        const caption = msg.content ? { caption: msg.content } : {};
                        let payload: AnyMessageContent;
                        if (type === "image") {
                            payload = { image: { url: msg.mediaUrl }, ...caption };
                        } else if (type === "video") {
                            payload = { video: { url: msg.mediaUrl }, ...caption };
                        } else if (type === "audio") {
                            payload = { audio: { url: msg.mediaUrl } };
                        } else {
                            payload = {
                                document: { url: msg.mediaUrl },
                                ...caption,
                                mimetype: "application/octet-stream",
                                fileName: msg.mediaUrl.split('/').pop() || "file"
                            };
                        }
                        sendAttempted = true;
                        await instance.socket.sendMessage(msg.jid, payload);
                    } else {
                        sendAttempted = true;
                        await instance.socket.sendMessage(msg.jid, { text: msg.content || "" });
                    }
                    sent = true;

                    // Aviso de inatividade entregue: agenda a avaliação de
                    // fechamento para daqui a 30 minutos. Falha aqui não
                    // derruba o envio — só registra erro no log.
                    if (isInactivityWarn(msg.mediaType)) {
                        try {
                            await inactivityDeps.createCloseRow({
                                sessionDbId: msg.sessionId,
                                jid: msg.jid,
                                sendAt: new Date(Date.now() + INACTIVITY_CLOSE_AFTER_MS),
                                payload: { warnSentAt: new Date().toISOString(), cycleId: msg.id },
                            });
                        } catch (closeScheduleError) {
                            logger.error("Cron", `Could not schedule inactivity close for ${msg.id}`, closeScheduleError);
                        }
                    }

                    if (msg.cronExpression) {
                        nextDate = getNextCronOccurrence(msg.cronExpression, systemTimezone, new Date());
                        await prisma.scheduledMessage.update({
                            where: { id: msg.id },
                            data: { sendAt: nextDate }
                        });
                    }

                    const finished = await scheduledMessageState.finish(
                        msg.id,
                        stateClaim.attempt_count,
                        msg.cronExpression ? "PENDING" : "SENT"
                    );
                    if (!finished) throw new Error("SCHEDULER_CLAIM_FENCED");

                    await prisma.scheduledMessage.update({
                        where: { id: msg.id },
                        data: { status: msg.cronExpression ? "PENDING" : "SENT" }
                    });
                } catch (error) {
                    logger.error("Cron", `Check failed for ${msg.id}`, error);
                    if (sent && !msg.cronExpression) {
                        // The durable result is SENT. Leave MySQL PROCESSING so the next loop reconciles it.
                        continue;
                    }
                    if (sent && msg.cronExpression && nextDate) {
                        // Supabase may already hold PENDING; reconciliation will restore the MySQL status.
                        continue;
                    }
                    if (sendAttempted) {
                        try {
                            const persisted = await scheduledMessageState.finish(
                                msg.id,
                                stateClaim.attempt_count,
                                "UNKNOWN_REVIEW",
                                "SEND_OUTCOME_UNKNOWN"
                            );
                            if (!persisted) logger.error("Cron", `Unknown send outcome was not recorded for ${msg.id}; claim is no longer current`);
                        } catch (stateError) {
                            logger.error("Cron", `Could not persist unknown send outcome for ${msg.id}`, stateError);
                        }
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "FAILED" }
                        });
                    } else {
                        try {
                            const persisted = await scheduledMessageState.finish(
                                msg.id,
                                stateClaim.attempt_count,
                                "FAILED",
                                "FAILED_BEFORE_SEND"
                            );
                            if (!persisted) logger.error("Cron", `Pre-send failure was not recorded for ${msg.id}; claim is no longer current`);
                        } catch (stateError) {
                            logger.error("Cron", `Could not persist pre-send failure for ${msg.id}`, stateError);
                        }
                        await prisma.scheduledMessage.updateMany({
                            where: { id: msg.id, status: "PROCESSING" },
                            data: { status: "FAILED" }
                        });
                    }
                }
            }

        } catch (error) {
            logger.error("Cron", "Scheduler error:", error);
        }
    });
    
    logger.info("Cron", "Scheduler initialized");
}
