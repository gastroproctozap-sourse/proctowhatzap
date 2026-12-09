import { prisma } from "../prisma";
import { clinicId, storeConfigured } from "../supabase/store";
import { getFlowStateStore, type FlowStateStore } from "./flow-state-store";
import type { ConversationFlowState } from "./menu-router";
import { recordAttendanceResult } from "./agenda-store";
import { attendanceService } from "@/modules/whatsapp/ai/attendance-runtime-service";
import { attendanceBlocksAutomation } from "@/modules/whatsapp/ai/attendance-read-gate";
import { createResponseJournal, humanPauseActive, scopedId, type ChatState } from "@/modules/whatsapp/ai/journal";
import { logger } from "../logger";
import type { ScheduledMessage } from "@prisma/client";

// ============================================================
// inactivity-service.ts — encerramento automático por inatividade
//
// Ciclo por conversa (chat WhatsApp):
//   1. Última mensagem do paciente marca t0.
//   2. t0+3h  → ScheduledMessage "inactivity_warn" envia UM aviso.
//   3. aviso+30min → ScheduledMessage "inactivity_close" avalia e
//      encerra o atendimento (limpa estado de fluxo) se nada mudou.
// Qualquer nova mensagem do paciente cancela as linhas PENDING do ciclo
// e reinicia a contagem. O estado durável vive nas próprias linhas
// ScheduledMessage (MySQL) + ledger Supabase (claim/finish com fencing)
// + eventos em clinic_attendance_results — sem migração de schema.
// ============================================================

export const INACTIVITY_WARN_AFTER_MS = 3 * 60 * 60 * 1000;
export const INACTIVITY_CLOSE_AFTER_MS = 30 * 60 * 1000;
// Janela de varredura da reconciliação: ciclos mais antigos que isso já
// expiraram (TTL de fluxo é 24h) — não vale criar fechamento retroativo.
export const INACTIVITY_RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
// Tolerância de relógio entre sendAt da linha e o timestamp do eco.
const ECHO_TOLERANCE_MS = 60 * 1000;
// Limite superior da janela do eco: o envio acontece no tick do sendAt,
// mas o cron pode atrasar por indisponibilidade. 30min cobre esse atraso
// e permanece muito abaixo do espaçamento mínimo entre avisos do mesmo
// chat (>=3h — novo aviso exige resposta do paciente + nova janela), o
// que torna impossível associar o eco de um ciclo ao aviso de outro.
export const INACTIVITY_WARN_ECHO_WINDOW_MS = 30 * 60 * 1000;

export const INACTIVITY_WARN_TEXT =
  "Olá! Faz um tempo que não conversamos. Você ainda precisa de ajuda com seu atendimento na Procto Gastro? " +
  "Se precisar, é só responder por aqui — caso contrário, encerrarei o atendimento por inatividade.";

export const MEDIA_INACTIVITY_WARN = "inactivity_warn";
export const MEDIA_INACTIVITY_CLOSE = "inactivity_close";

type ClosePayload = { warnSentAt: string; cycleId: string };

export function isInactivityWarn(mediaType: string | null | undefined) {
  return mediaType === MEDIA_INACTIVITY_WARN;
}
export function isInactivityClose(mediaType: string | null | undefined) {
  return mediaType === MEDIA_INACTIVITY_CLOSE;
}
export function parseInactivityClose(content: string | null | undefined): ClosePayload | null {
  if (!content) return null;
  try {
    const v = JSON.parse(content) as Record<string, unknown>;
    if (v && v.kind === "inactivity_close" && typeof v.warnSentAt === "string" && typeof v.cycleId === "string") {
      return { warnSentAt: v.warnSentAt, cycleId: v.cycleId };
    }
  } catch { /* não é payload de ciclo */ }
  return null;
}
export function inactivityCloseContent(payload: ClosePayload) {
  return JSON.stringify({ kind: "inactivity_close", ...payload });
}

export type InactivityMessage = Pick<ScheduledMessage, "id" | "sessionId" | "jid" | "content" | "mediaType" | "sendAt" | "createdAt"> & {
  session?: { sessionId: string; userId: string } | null;
};

export type InactivityDeps = {
  cancelPendingRows(sessionDbId: string, jid: string): Promise<number>;
  createWarnRow(input: { sessionDbId: string; jid: string; sendAt: Date }): Promise<unknown>;
  createCloseRow(input: { sessionDbId: string; jid: string; sendAt: Date; payload: ClosePayload }): Promise<unknown>;
  latestInboundAt(sessionDbId: string, jid: string): Promise<Date | null>;
  inboundAfter(sessionDbId: string, jid: string, since: Date): Promise<boolean>;
  humanBlocked(input: { whatsappSessionId: string; userId: string; jid: string }): Promise<boolean>;
  journalHumanActive(whatsappSessionId: string, jid: string): Promise<boolean>;
  flowState(flowKey: string): Promise<ConversationFlowState | null>;
  clearFlow(flowKey: string): Promise<void>;
  recordEvent(input: { result: string; idempotencyKey: string; payload: Record<string, unknown> }): Promise<unknown>;
  // Reconciliação de ciclos órfãos (aviso SENT sem linha de fechamento).
  listSentWarns(notBefore: Date): Promise<InactivityMessage[]>;
  hasCloseRowFor(sessionDbId: string, jid: string, createdAfter: Date): Promise<boolean>;
  // Eco = mensagem fromMe persistida com o texto exato do aviso, dentro
  // da janela [notBefore, notAfter] — associada deterministicamente ao
  // ciclo deste warn (janelas de ciclos distintos nunca se sobrepõem).
  warnEchoSentAt(sessionDbId: string, jid: string, notBefore: Date, notAfter: Date): Promise<Date | null>;
  now(): Date;
};

export function flowKeyFor(whatsappSessionId: string, userId: string, jid: string) {
  return `${clinicId()}:${userId}:${scopedId("whatsapp-conversation", whatsappSessionId, jid)}`;
}

// Cancela o ciclo pendente do chat e abre um novo: aviso em +3h.
// Chamado a cada mensagem recebida do paciente (não-fromMe).
export async function resetInactivityCycle(deps: InactivityDeps, input: { sessionDbId: string; jid: string }) {
  const cancelled = await deps.cancelPendingRows(input.sessionDbId, input.jid);
  const sendAt = new Date(deps.now().getTime() + INACTIVITY_WARN_AFTER_MS);
  await deps.createWarnRow({ sessionDbId: input.sessionDbId, jid: input.jid, sendAt });
  if (cancelled) {
    logger.info("Inactivity", "ciclo renovado", { jid: input.jid, cancelled });
  }
}

// Re-validação barata antes do envio do aviso: se chegou mensagem do
// paciente depois que a linha foi criada, o ciclo já foi substituído —
// a linha ficou obsoleta e deve morrer sem enviar.
export async function warnRowIsStale(deps: InactivityDeps, msg: InactivityMessage) {
  const latest = await deps.latestInboundAt(msg.sessionId, msg.jid);
  return !!latest && latest.getTime() > msg.createdAt.getTime();
}

// Avaliação do fechamento (chamada pelo cron com a linha já claimed).
// Retorna true quando o ciclo foi encerrado de fato.
export async function runInactivityClose(deps: InactivityDeps, msg: InactivityMessage): Promise<{ closed: boolean; reason: string }> {
  const payload = parseInactivityClose(msg.content);
  const whatsappSessionId = msg.session?.sessionId;
  const userId = msg.session?.userId;
  if (!payload || !whatsappSessionId || !userId) {
    await deps.recordEvent({
      result: "INACTIVITY_CLOSE_SKIPPED",
      idempotencyKey: `wa-inact:close:${msg.id}:invalid`,
      payload: { reason: "payload_or_session_missing", messageId: msg.id },
    }).catch(() => {});
    return { closed: false, reason: "invalid_payload" };
  }

  const base = { cycleId: payload.cycleId, warnSentAt: payload.warnSentAt, messageId: msg.id };
  // Idempotência por ciclo (não por linha): uma segunda close row do mesmo
  // ciclo — ex.: reconciliada após corrida — gera a MESMA chave de evento.
  const eventKey = (suffix: string) => `wa-inact:close:${payload.cycleId}:${suffix}`;

  // 1) Paciente respondeu depois do aviso → ciclo já morto (o reset também
  //    cancelaria a linha; isto cobre corridas e reinício).
  const replied = await deps.inboundAfter(msg.sessionId, msg.jid, new Date(payload.warnSentAt));
  if (replied) {
    await deps.recordEvent({ result: "INACTIVITY_CLOSE_SKIPPED", idempotencyKey: eventKey("replied"), payload: { ...base, reason: "patient_replied" } }).catch(() => {});
    return { closed: false, reason: "patient_replied" };
  }

  // 2) Atendimento humano ativo (serviço + journal do chat) → nunca fechar.
  const humanBlocked = await deps.humanBlocked({ whatsappSessionId, userId, jid: msg.jid })
    .catch(() => true); // falha na checagem = estado incerto → não fecha
  const journalHuman = await deps.journalHumanActive(whatsappSessionId, msg.jid).catch(() => true);
  if (humanBlocked || journalHuman) {
    await deps.recordEvent({ result: "INACTIVITY_CLOSE_SKIPPED", idempotencyKey: eventKey("human"), payload: { ...base, reason: "human_active" } }).catch(() => {});
    return { closed: false, reason: "human_active" };
  }

  // 3) Fluxo de agenda/exame em andamento → continuidade pendente → não fecha.
  const flowKey = flowKeyFor(whatsappSessionId, userId, msg.jid);
  const flow = await deps.flowState(flowKey).catch(() => null);
  if (flow?.activeFlow) {
    await deps.recordEvent({ result: "INACTIVITY_CLOSE_SKIPPED", idempotencyKey: eventKey("flow"), payload: { ...base, reason: "flow_active", activeFlow: flow.activeFlow } }).catch(() => {});
    return { closed: false, reason: "flow_active" };
  }

  // 4) Encerramento: limpa estado de fluxo/dicas (histórico de mensagens
  //    e a conversa de IA são preservados integralmente) e registra evento.
  await deps.clearFlow(flowKey);
  await deps.recordEvent({
    result: "INACTIVITY_CLOSED",
    idempotencyKey: eventKey("done"),
    payload: { ...base, closedAt: deps.now().toISOString() },
  }).catch(() => {});
  logger.info("Inactivity", "atendimento encerrado por inatividade", { jid: msg.jid, cycleId: payload.cycleId });
  return { closed: true, reason: "closed" };
}

// Reconciliação idempotente: aviso SENT sem inactivity_close correspondente
// (crash entre envio e createCloseRow). O warnSentAt vem do eco persistido
// da mensagem real — nunca de aproximação. Sem eco ainda → tenta no próximo
// tick. Roda dentro do tick único do cron: sem paralelismo, sem duplicata.
// Guarda contra ticks sobrepostos (callback do cron pode reentrar se o
// anterior ainda estiver rodando): uma reconciliação por chat por vez.
const reconcileInflight = new Set<string>();

export async function reconcileInactivityCycles(deps: InactivityDeps): Promise<{ scanned: number; created: number }> {
  const notBefore = new Date(deps.now().getTime() - INACTIVITY_RECONCILE_WINDOW_MS);
  const warns = await deps.listSentWarns(notBefore);
  let created = 0;
  for (const warn of warns) {
    const key = `${warn.sessionId}${warn.jid}`;
    if (reconcileInflight.has(key)) continue;
    reconcileInflight.add(key);
    try {
      // Close de OUTRO ciclo (criado antes deste aviso) não suprime o
      // fechamento deste ciclo — a comparação é por createdAt >= sendAt.
      if (await deps.hasCloseRowFor(warn.sessionId, warn.jid, warn.sendAt)) continue;
      const echoAt = await deps.warnEchoSentAt(
        warn.sessionId, warn.jid,
        new Date(warn.sendAt.getTime() - ECHO_TOLERANCE_MS),
        new Date(warn.sendAt.getTime() + INACTIVITY_WARN_ECHO_WINDOW_MS),
      );
      if (!echoAt) continue; // eco ainda não persistido — retenta no próximo tick
      await deps.createCloseRow({
        sessionDbId: warn.sessionId,
        jid: warn.jid,
        sendAt: new Date(echoAt.getTime() + INACTIVITY_CLOSE_AFTER_MS),
        payload: { warnSentAt: echoAt.toISOString(), cycleId: warn.id },
      });
      created++;
      logger.info("Inactivity", "ciclo órfão reconciliado", { jid: warn.jid, warnId: warn.id, warnSentAt: echoAt.toISOString() });
    } finally {
      reconcileInflight.delete(key);
    }
  }
  return { scanned: warns.length, created };
}

// ---------- Dependências padrão (produção) ----------

export function defaultInactivityDeps(): InactivityDeps {
  const flowStates: FlowStateStore = getFlowStateStore();
  return {
    async cancelPendingRows(sessionDbId, jid) {
      const res = await prisma.scheduledMessage.updateMany({
        where: {
          sessionId: sessionDbId,
          jid,
          status: "PENDING",
          mediaType: { in: [MEDIA_INACTIVITY_WARN, MEDIA_INACTIVITY_CLOSE] },
        },
        data: { status: "CANCELLED" },
      });
      return res.count;
    },
    createWarnRow({ sessionDbId, jid, sendAt }) {
      return prisma.scheduledMessage.create({
        data: { sessionId: sessionDbId, jid, content: INACTIVITY_WARN_TEXT, sendAt, mediaType: MEDIA_INACTIVITY_WARN, status: "PENDING" },
      });
    },
    createCloseRow({ sessionDbId, jid, sendAt, payload }) {
      return prisma.scheduledMessage.create({
        data: { sessionId: sessionDbId, jid, content: inactivityCloseContent(payload), sendAt, mediaType: MEDIA_INACTIVITY_CLOSE, status: "PENDING" },
      });
    },
    async latestInboundAt(sessionDbId, jid) {
      const msg = await prisma.message.findFirst({
        where: { sessionId: sessionDbId, remoteJid: jid, fromMe: false },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      });
      return msg?.timestamp ?? null;
    },
    async inboundAfter(sessionDbId, jid, since) {
      const msg = await prisma.message.findFirst({
        where: { sessionId: sessionDbId, remoteJid: jid, fromMe: false, timestamp: { gt: since } },
        select: { id: true },
      });
      return !!msg;
    },
    async humanBlocked({ whatsappSessionId, userId, jid }) {
      return attendanceBlocksAutomation(attendanceService, { userId, authMethod: "session" }, whatsappSessionId, jid);
    },
    async journalHumanActive(whatsappSessionId, jid) {
      const journal = createResponseJournal();
      const chat = await journal.read<ChatState>(JSON.stringify([whatsappSessionId, jid]));
      return !!chat && humanPauseActive(chat);
    },
    flowState: key => flowStates.get(key),
    clearFlow: async key => {
      await flowStates.set(key, null);
      await flowStates.set(`${key}:hints`, null);
    },
    async listSentWarns(notBefore) {
      return prisma.scheduledMessage.findMany({
        where: { mediaType: MEDIA_INACTIVITY_WARN, status: "SENT", sendAt: { gte: notBefore } },
        select: { id: true, sessionId: true, jid: true, content: true, mediaType: true, sendAt: true, createdAt: true },
      });
    },
    async hasCloseRowFor(sessionDbId, jid, createdAfter) {
      const count = await prisma.scheduledMessage.count({
        where: { sessionId: sessionDbId, jid, mediaType: MEDIA_INACTIVITY_CLOSE, createdAt: { gte: createdAfter } },
      });
      return count > 0;
    },
    async warnEchoSentAt(sessionDbId, jid, notBefore, notAfter) {
      // Eco do aviso: fromMe + texto exato + timestamp dentro da janela
      // do ciclo. O limite superior impede reutilizar o eco de um aviso
      // posterior quando o eco deste ciclo ainda não foi persistido.
      const echo = await prisma.message.findFirst({
        where: { sessionId: sessionDbId, remoteJid: jid, fromMe: true, content: INACTIVITY_WARN_TEXT, timestamp: { gte: notBefore, lte: notAfter } },
        orderBy: { timestamp: "asc" },
        select: { timestamp: true },
      });
      return echo?.timestamp ?? null;
    },
    recordEvent: input => recordAttendanceResult({
      sessionId: "clinic-inactivity",
      conversationId: `wa-inact:${input.idempotencyKey}`,
      requestId: input.idempotencyKey,
      result: input.result,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload,
    }),
    now: () => new Date(),
  };
}

export function inactivityEnabled() {
  return storeConfigured();
}
