// ============================================================
// conversation-memory.ts — memória conversacional estruturada.
//
// Deriva, a cada turno, um snapshot do que a conversa sabe — sem criar
// tabelas nem armazenamento novo. As fontes já existentes cobrem a
// persistência:
//   - estado do fluxo  → JournalFlowStateStore (journal criptografado,
//                        TTL 24h, chave clinic:owner:conversation)
//   - dicas pré-fluxo  → mesma store, chave "<flowKey>:hints"
//   - oferta de agenda → última mensagem do assistente + TTL
//   - histórico recente → ai_messages (contextForReply, já com PII
//                        redigida antes de chegar ao LLM)
//
// Nada aqui comprova identidade civil nem autoriza operação: é apenas
// contexto de leitura para interpretação e resposta.
// ============================================================

import type { ConversationFlowState } from "./menu-router";
import type { IntentAnalysis } from "./intent-engine";

export type MemoryFactStatus = "confirmed" | "preference" | "pending" | "hypothesis";

export interface MemoryFact {
  value: string;
  status: MemoryFactStatus;
}

export interface ConversationMemory {
  // Serviço e entidades — somente o que foi explícito.
  service?: MemoryFact;          // consultation | exam | procedure
  specialty?: MemoryFact;
  professional?: MemoryFact;
  modality?: MemoryFact;         // convenio | particular
  consultationType?: MemoryFact; // primeira | retorno
  convenioName?: MemoryFact;
  examType?: MemoryFact;
  // Preferências de agenda (datas já absolutas YYYY-MM-DD).
  date?: MemoryFact;
  weekday?: MemoryFact;
  period?: MemoryFact;           // manha | tarde | noite
  minHour?: MemoryFact;
  earliest?: MemoryFact;
  nextWeek?: MemoryFact;
  professionalAny?: MemoryFact;
  referredPatient?: MemoryFact;  // self | third_party
  // Estado operacional.
  activeFlow?: "consultations" | "exams" | "procedures" | "other";
  step?: number;
  lastQuestion?: string;
  patientBound?: boolean;        // patientId presente — nunca expõe o id
  patientVerification?: string;  // confirmado | pendente | pulado
  // Última oferta válida e seu contexto.
  lastOffer?: {
    kind: "schedule" | "human" | "continue";
    contextLabel: string | null;
    fresh: boolean;
  };
}

const SCHEDULE_OFFER_TAG = "posso verificar os horários disponíveis";
const CONTINUE_OFFER_TAG = "Posso ajudar você com mais alguma coisa?";
const HUMAN_OFFER_TAG = "encaminhar"; // ofertas de handoff contêm "encaminhar à recepção"

function fact(value: string | undefined | null, status: MemoryFactStatus = "confirmed"): MemoryFact | undefined {
  const v = (value ?? "").trim();
  return v ? { value: v, status } : undefined;
}

function pref(value: string | number | undefined | null, status: MemoryFactStatus = "preference"): MemoryFact | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return { value: String(value), status };
}

/**
 * Monta a memória estruturada do turno.
 *
 * @param flowState  estado ativo do fluxo de consultas/exames (pode ser null)
 * @param hints      dicas guardadas pré-oferta (`<flowKey>:hints`)
 * @param lastAssistant  última mensagem do assistente (para oferta válida)
 * @param offerTtlMs janela de validade da oferta
 * @param analysis   análise intent-engine da mensagem atual (opcional)
 */
export function buildConversationMemory(opts: {
  flowState?: ConversationFlowState | null;
  hints?: Partial<ConversationFlowState["data"]> | null;
  lastAssistant?: { content?: string; created_at?: string } | null;
  offerTtlMs?: number;
  analysis?: IntentAnalysis | null;
  now?: Date;
}): ConversationMemory {
  const mem: ConversationMemory = {};
  const data = opts.flowState?.data ?? {};
  const hints = opts.hints ?? {};

  // ---- Fatos do fluxo ativo (confirmados pela jornada do paciente) ----
  if (opts.flowState?.activeFlow) mem.activeFlow = opts.flowState.activeFlow;
  if (opts.flowState?.step) mem.step = opts.flowState.step;
  if (opts.flowState?.lastQuestion) mem.lastQuestion = opts.flowState.lastQuestion;

  if (opts.flowState?.activeFlow === "consultations") mem.service = { value: "consultation", status: "confirmed" };
  else if (opts.flowState?.activeFlow === "exams") mem.service = { value: "exam", status: "confirmed" };
  else if (opts.flowState?.activeFlow === "procedures") mem.service = { value: "procedure", status: "confirmed" };

  mem.specialty = fact(data.specialtyQuery ?? data.specialty)
    ?? (opts.analysis?.specialty ? { value: opts.analysis.specialty, status: "preference" as const } : undefined);
  mem.modality = fact(data.modality);
  mem.consultationType = fact(data.consultationType);
  mem.convenioName = fact(data.convenioName);
  mem.examType = fact(data.examType);
  mem.professionalAny = data.professionalAny ? { value: "any", status: "confirmed" } : undefined;
  mem.professional = fact(data.professionalQuery ?? data.professionalName);
  mem.referredPatient = fact(data.referredPatient);

  // ---- Preferências de agenda: fluxo ativo (confirmadas) > hints (preferência) ----
  const pref_ = { ...(hints.slotPreference ?? {}), ...(data.slotPreference ?? {}) };
  if (Object.keys(pref_).length) {
    if (pref_.date) mem.date = { value: pref_.date, status: "confirmed" };
    if (pref_.weekday !== undefined) mem.weekday = { value: String(pref_.weekday), status: "confirmed" };
    if (pref_.period) mem.period = { value: pref_.period, status: "confirmed" };
    if (pref_.minHour !== undefined) mem.minHour = { value: String(pref_.minHour), status: "confirmed" };
    if (pref_.earliest) mem.earliest = { value: "true", status: "preference" };
    if (pref_.nextWeek) mem.nextWeek = { value: "true", status: "preference" };
  }
  // Fallback: análise da mensagem atual quando não há fluxo/hints.
  if (!mem.date && opts.analysis?.date) mem.date = { value: opts.analysis.date, status: "preference" };
  if (mem.weekday === undefined && opts.analysis?.weekday !== undefined) mem.weekday = { value: String(opts.analysis.weekday), status: "preference" };
  if (!mem.period && opts.analysis?.period) mem.period = { value: opts.analysis.period, status: "preference" };

  // Entidades das dicas (pré-oferta): só viram "preference" se o fluxo não
  // já confirmou um valor mais forte.
  if (!mem.specialty && hints.specialtyQuery) mem.specialty = { value: hints.specialtyQuery, status: "preference" };
  if (!mem.professional && hints.professionalQuery) mem.professional = { value: hints.professionalQuery, status: "preference" };
  if (!mem.professionalAny && hints.professionalAny) mem.professionalAny = { value: "any", status: "preference" };
  if (!mem.referredPatient && hints.referredPatient) mem.referredPatient = { value: hints.referredPatient, status: "preference" };

  // ---- Paciente: presença do vínculo, nunca dados civis ----
  if (data.patientId) {
    mem.patientBound = true;
    mem.patientVerification = data.patientVerification ?? "pendente";
  }

  // ---- Última oferta válida ----
  const last = opts.lastAssistant?.content ?? "";
  const ttl = opts.offerTtlMs ?? 24 * 60 * 60 * 1000;
  const created = opts.lastAssistant?.created_at ? Date.parse(opts.lastAssistant.created_at) : NaN;
  const fresh = !Number.isFinite(created)
    ? true
    : (opts.now ?? new Date()).getTime() - created < ttl;
  if (last.includes(SCHEDULE_OFFER_TAG)) {
    mem.lastOffer = { kind: "schedule", contextLabel: null, fresh };
  } else if (last.includes(CONTINUE_OFFER_TAG)) {
    mem.lastOffer = { kind: "continue", contextLabel: null, fresh };
  } else if (/encaminhar[^.]*recep[cç]/i.test(last)) {
    mem.lastOffer = { kind: "human", contextLabel: null, fresh };
  }

  return mem;
}

/**
 * Resumo textual compacto e sem PII para enriquecer o contexto de
 * retrieval/LLM ("contexto: consulta gastroenterologia, preferência manhã,
 * data 2026-11-27"). Somente fatos não sensíveis.
 */
export function memoryContextLine(mem: ConversationMemory): string | null {
  const parts: string[] = [];
  if (mem.service) parts.push({ consultation: "consulta", exam: "exame", procedure: "procedimento" }[mem.service.value] ?? mem.service.value);
  if (mem.specialty) parts.push(mem.specialty.value);
  if (mem.date) parts.push(`data ${mem.date.value}`);
  if (mem.period) parts.push({ manha: "manhã", tarde: "tarde", noite: "noite" }[mem.period.value] ?? mem.period.value);
  if (mem.minHour) parts.push(`a partir das ${mem.minHour.value}h`);
  if (mem.modality) parts.push(mem.modality.value === "convenio" ? "convênio" : "particular");
  if (mem.consultationType) parts.push(mem.consultationType.value === "retorno" ? "retorno" : "primeira consulta");
  if (mem.professionalAny) parts.push("qualquer profissional");
  else if (mem.professional) parts.push(`profissional ${mem.professional.value}`);
  if (mem.referredPatient?.value === "third_party") parts.push("atendimento para terceiro");
  return parts.length ? parts.join(", ") : null;
}
