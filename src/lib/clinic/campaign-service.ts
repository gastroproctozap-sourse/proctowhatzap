import { storeConfigured } from "../supabase/store";
import { logger } from "../logger";
import { retrieveKnowledge, type KnowledgeSource } from "../knowledge/rag";
import {
  effectiveKindForSlot,
  type ScheduleRule,
  type SlotKind,
  type SlotClassification,
} from "./slot-agenda";
import { whatsappJidFromDigits } from "./phone";
import { reminderText, cancellationText } from "./message-templates";
import { examPrepExcerpt } from "./exam-prep";

// ============================================================
// campaign-service.ts — Transmissão em massa: Campanha consulta
// e Campanha Exames (modo automático e manual).
//
// Fontes de elegibilidade (somente dados já persistidos no
// Supabase operacional — nenhuma consulta adicional ao XClinic):
//  - CONSULTA: clinic_appointments CONFIRMED cuja classificação
//    efetiva do slot é CONSULTA + clinic_appointment_requests
//    CONFIRMED sem flag de exame.
//  - EXAMES:   clinic_appointments CONFIRMED com slot classificado
//    EXAME + clinic_appointment_requests CONFIRMED com
//    attendance_context.exam=true.
// A classificação é por agendamento/horário — nunca por médico ou
// especialidade. Classificação inconclusiva → não envia.
//
// Segurança: idempotency_key UNIQUE por (campanha, paciente,
// agendamento); opt-out por paciente; respeito a janela/horário/
// dias/intervalo/limite; resposta do paciente nunca altera o
// XClinic; envio via sendManuallyOnce (mesmo guard do confirmation).
// ============================================================

export type CampaignKind = "CONSULTA" | "EXAMES";
export const CAMPAIGN_KINDS: CampaignKind[] = ["CONSULTA", "EXAMES"];
export const CAMPAIGN_NAMES: Record<CampaignKind, string> = {
  CONSULTA: "Campanha consulta",
  EXAMES: "Campanha Exames",
};

export type CampaignMode = "AUTO" | "MANUAL";
export type RecipientStatus = "PENDING" | "QUEUED" | "SENT" | "FAILED" | "SKIPPED" | "RESPONDED";
export type CampaignResponse = "CONFIRMED" | "CANNOT_ATTEND" | "RESCHEDULE" | "HUMAN" | "OTHER";

export type CampaignConfig = {
  leadMinutes: number;          // antecedência do envio antes do agendamento
  windowStart: string;          // "HH:MM" America/Sao_Paulo
  windowEnd: string;
  weekdays: number[];           // 1=segunda ... 6=sábado (0/7=domingo fora do padrão)
  minIntervalSeconds: number;   // intervalo mínimo entre envios
  maxPerHour: number;           // limite de envios por hora
  maxAttempts: number;
  failurePolicy: "retry" | "skip";
};

export const DEFAULT_CAMPAIGN_CONFIG: CampaignConfig = {
  leadMinutes: 24 * 60,
  windowStart: "08:00",
  windowEnd: "19:00",
  weekdays: [1, 2, 3, 4, 5, 6],
  minIntervalSeconds: 30,
  maxPerHour: 60,
  maxAttempts: 3,
  failurePolicy: "retry",
};

export type CampaignRow = {
  id: string;
  clinic_id: string;
  kind: CampaignKind;
  name: string;
  mode: CampaignMode;
  enabled: boolean;
  session_id: string | null;
  config: Partial<CampaignConfig>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export function normalizeCampaignConfig(raw: unknown): CampaignConfig {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, d: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;
  const hhmm = (v: unknown, d: string) =>
    typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d;
  const weekdays = Array.isArray(c.weekdays)
    ? [...new Set(c.weekdays.filter((d): d is number => typeof d === "number" && d >= 0 && d <= 6))]
    : DEFAULT_CAMPAIGN_CONFIG.weekdays;
  return {
    leadMinutes: num(c.leadMinutes, DEFAULT_CAMPAIGN_CONFIG.leadMinutes, 15, 60 * 24 * 30),
    windowStart: hhmm(c.windowStart, DEFAULT_CAMPAIGN_CONFIG.windowStart),
    windowEnd: hhmm(c.windowEnd, DEFAULT_CAMPAIGN_CONFIG.windowEnd),
    weekdays: weekdays.length ? weekdays : DEFAULT_CAMPAIGN_CONFIG.weekdays,
    minIntervalSeconds: num(c.minIntervalSeconds, DEFAULT_CAMPAIGN_CONFIG.minIntervalSeconds, 1, 3600),
    maxPerHour: num(c.maxPerHour, DEFAULT_CAMPAIGN_CONFIG.maxPerHour, 1, 500),
    maxAttempts: num(c.maxAttempts, DEFAULT_CAMPAIGN_CONFIG.maxAttempts, 1, 10),
    failurePolicy: c.failurePolicy === "skip" ? "skip" : "retry",
  };
}

// ---------- Tipos de elegibilidade ----------

export type EligibleAppointment = {
  patientId: string;
  jid: string | null;
  patientName: string | null;
  phoneDigits: string | null;
  campaignOptOut: boolean;
  appointmentKey: string;
  slotId: string | null;
  startsAt: string | null;
  serviceLabel: string | null;
  professionalId: string | null;
  professionalName: string | null;
  kind: SlotKind | null;
  source: "WA_AKG" | "XCLINIC";
};

export type CampaignRecipientRow = {
  id: string;
  campaign_id: string;
  patient_id: string | null;
  jid: string | null;
  patient_name: string | null;
  appointment_key: string;
  appointment_kind: CampaignKind;
  slot_id: string | null;
  scheduled_for: string | null;
  service_label: string | null;
  professional_name: string | null;
  message_text: string | null;
  status: RecipientStatus;
  response: CampaignResponse | null;
  attempts: number;
  idempotency_key: string;
  last_error: string | null;
  sent_at: string | null;
  responded_at: string | null;
  created_at: string;
};

// ---------- Deps injetáveis ----------

export type CampaignDeps = {
  listCampaigns(): Promise<CampaignRow[]>;
  upsertCampaign(row: {
    kind: CampaignKind; name: string; mode: CampaignMode; enabled: boolean;
    sessionId?: string | null; config: CampaignConfig; actorId?: string | null;
  }): Promise<CampaignRow>;
  listConfirmedAppointments(): Promise<Array<Record<string, unknown>>>;
  listConfirmedRequests(): Promise<Array<Record<string, unknown>>>;
  listScheduleRules(): Promise<ScheduleRule[]>;
  listClassifications(slotIds: string[]): Promise<Map<string, SlotClassification>>;
  catalogName(id: string | null | undefined): Promise<string | null>;
  listRecipients(campaignId: string, statuses?: RecipientStatus[]): Promise<CampaignRecipientRow[]>;
  upsertRecipients(rows: Array<Record<string, unknown>>): Promise<unknown>;
  updateRecipient(id: string, patch: Record<string, unknown>): Promise<unknown>;
  recordEvent(input: { campaignId?: string | null; recipientId?: string | null; event: string; payload?: Record<string, unknown> }): Promise<unknown>;
  listEvents(campaignId: string, limit?: number): Promise<Array<Record<string, unknown>>>;
  setPatientOptOut(patientId: string, optOut: boolean): Promise<unknown>;
  findPatientByJid(jid: string): Promise<{ id: string; campaign_opt_out?: boolean } | null>;
  latestAnsweredRecipient(jid: string): Promise<CampaignRecipientRow | null>;
  slotStart?(slotId: string | null | undefined): Promise<string | null>;
  now(): Date;
  sendWhatsApp(input: { sessionId: string; jid: string; text: string; idempotencyKey: string; fingerprint: string }): Promise<{ duplicate: boolean }>;
  retrieveKnowledge?: (question: string) => Promise<KnowledgeSource[]>;
};

// ---------- Classificação de resposta (puro) ----------

const RE_CONFIRM = /\b(confirmo|confirmar|confirmado|presente|presenca|vou comparecer|pode contar|estarei la|confirmo minha presença|ok|certo|fechado|combinado|👍|👌)\b/i;
const RE_CANNOT = /\b(n[aã]o poderei|nao poderei|n[aã]o vou poder|n[aã]o vou comparecer|n[aã]o poderei comparecer|n[aã]o\s+(vou\s+)?confirm|nao\s+(vou\s+)?confirm|n[aã]o confirmarei|faltar|desmarcar|cancelar|n[aã]o consigo ir|imprevisto|n[aã]o irei)\b/i;
const RE_RESCHEDULE = /\b(mudar|trocar|remarcar|reagendar|outro hor[áa]rio|outro dia|adiar|antecipar|preciso mudar|quero remarcar|alterar)\b/i;
const RE_HUMAN = /\b(atendente|humano|pessoa|recepcao|recep[cç][aã]o|falar com alguem|atendimento humano|operador)\b/i;
const RE_OPTOUT = /\b(parar|stop|descadastrar|remover|cancelar inscri[cç][aã]o|n[aã]o quero receber|pare de enviar|sair da lista|opt.?out)\b/i;

export type CampaignReplyKind = "CONFIRM" | "CANNOT_ATTEND" | "RESCHEDULE" | "HUMAN" | "OPTOUT" | null;

export function classifyCampaignReply(text: string): CampaignReplyKind {
  const t = text.trim();
  if (!t || t.length > 400) return null;
  // Respostas numéricas do CTA "1 = confirmar, 2 = não confirmar".
  if (/^[1１]$/.test(t) || /^confirmar[.!]?$/i.test(t)) return "CONFIRM";
  if (/^[2２]$/.test(t) || /^n[aã]o\s+confirmar[.!]?$/i.test(t)) return "CANNOT_ATTEND";
  // Opt-out primeiro — máxima prioridade de privacidade.
  if (RE_OPTOUT.test(t)) return "OPTOUT";
  if (RE_RESCHEDULE.test(t)) return "RESCHEDULE";
  if (RE_CANNOT.test(t)) return "CANNOT_ATTEND";
  if (RE_HUMAN.test(t)) return "HUMAN";
  if (RE_CONFIRM.test(t)) return "CONFIRM";
  return null;
}

// ---------- Mensagem ----------

export async function renderCampaignMessage(
  deps: CampaignDeps,
  item: Pick<EligibleAppointment, "kind" | "patientName" | "serviceLabel" | "professionalName" | "startsAt"> & { appointmentKind: CampaignKind },
): Promise<string> {
  const kind = item.appointmentKind === "EXAMES" ? "exame" as const : "consulta" as const;
  const text = reminderText({
    patientName: item.patientName ?? "",
    kind,
    serviceLabel: item.serviceLabel ?? (kind === "exame" ? "Exame" : "Consulta"),
    professionalName: item.professionalName,
    startsAt: item.startsAt ?? "",
  });
  // Exames mantêm o bloco de preparo da base de conhecimento — informação
  // clínica que não pode se perder no lembrete.
  if (kind === "exame") {
    const retrieve = deps.retrieveKnowledge ?? (storeConfigured() ? retrieveKnowledge : null);
    const prep = await examPrepExcerpt(retrieve, item.serviceLabel);
    if (prep) return `${text}\n\nOrientações de preparo:\n${prep}`;
  }
  return text;
}

// Mensagem de alerta personalizada (seleção manual). Placeholders:
// {nome}, {primeiro_nome}, {servico}, {profissional}, {data}, {hora}.
export function renderCustomCampaignMessage(
  template: string,
  item: Pick<EligibleAppointment, "patientName" | "serviceLabel" | "professionalName" | "startsAt">,
): string {
  const name = (item.patientName ?? "").trim();
  const firstName = name.split(/\s+/)[0] ?? "";
  let date = "";
  let time = "";
  if (item.startsAt) {
    const d = new Date(Date.parse(item.startsAt) - 3 * 3600_000); // America/Sao_Paulo UTC-3
    const p2 = (n: number) => String(n).padStart(2, "0");
    date = `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}`;
    time = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
  }
  const map: Record<string, string> = {
    "{nome}": name,
    "{primeiro_nome}": firstName,
    "{servico}": item.serviceLabel ?? "",
    "{profissional}": item.professionalName ?? "",
    "{data}": date,
    "{hora}": time,
  };
  return template.replace(/\{(?:nome|primeiro_nome|servico|profissional|data|hora)\}/g, m => map[m] ?? m);
}

// ---------- Janela de envio ----------

function localParts(iso: string): { weekday: number; minutes: number } {
  const d = new Date(Date.parse(iso) - 3 * 3600_000); // America/Sao_Paulo UTC-3 fixo
  return {
    weekday: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}
function hhmmToMin(v: string): number {
  const [h, m] = v.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function withinSendWindow(config: CampaignConfig, at: Date): boolean {
  const { weekday, minutes } = localParts(at.toISOString());
  if (!config.weekdays.includes(weekday)) return false;
  return minutes >= hhmmToMin(config.windowStart) && minutes <= hhmmToMin(config.windowEnd);
}

// ---------- Coleta de elegibilidade ----------

function patientPhoneDigits(p: Record<string, unknown> | undefined | null): string | null {
  const raw = (p?.phone_digits ?? p?.phone) as string | null | undefined;
  const d = (raw ?? "").replace(/\D/g, "");
  // Celular BR: 12-13 dígitos com DDD; fixo 10-11. Fora disso = inválido.
  return d.length >= 10 && d.length <= 13 ? d : null;
}

// Classifica o slot para decidir a campanha. Retorna a kind efetiva
// ou null quando inconclusiva (nunca enviar nesses casos). Regras e
// classificações são pré-carregadas uma única vez por coleta.
async function classifyAppointmentSlot(
  deps: CampaignDeps,
  slot: Record<string, unknown> | null | undefined,
  ctx: { rules: ScheduleRule[]; classifications: Map<string, SlotClassification> },
): Promise<{ kind: SlotKind | null; serviceLabel: string | null; professionalName: string | null }> {
  if (!slot) return { kind: null, serviceLabel: null, professionalName: null };
  const override = ctx.classifications.get(String(slot.id)) ?? null;
  const info = effectiveKindForSlot(
    {
      source: String(slot.source ?? ""),
      service: (slot.service as string | null) ?? null,
      professional_id: (slot.professional_id as string | null) ?? null,
      starts_at: String(slot.starts_at ?? ""),
    },
    override,
    ctx.rules,
  );
  const professionalName = await deps.catalogName((slot.professional_id as string | null) ?? null).catch(() => null);
  return { kind: info.kind, serviceLabel: (slot.service as string | null) ?? null, professionalName };
}

function kindToCampaign(kind: SlotKind | null): CampaignKind | null {
  if (kind === "CONSULTA") return "CONSULTA";
  if (kind === "EXAME") return "EXAMES";
  return null;
}

export async function collectEligible(
  deps: CampaignDeps,
  kind: CampaignKind,
  now: Date,
): Promise<EligibleAppointment[]> {
  const [appointments, requests, rules] = await Promise.all([
    deps.listConfirmedAppointments().catch(() => []),
    deps.listConfirmedRequests().catch(() => []),
    deps.listScheduleRules().catch(() => [] as ScheduleRule[]),
  ]);
  // Classificações de todos os slots referenciados — uma query só.
  const slotIds = [
    ...new Set(
      [...appointments, ...requests]
        .map(r => ((r.slot as Record<string, unknown> | null)?.id as string | undefined))
        .filter((x): x is string => !!x),
    ),
  ];
  const classMap = slotIds.length
    ? await deps.listClassifications(slotIds).catch(() => new Map<string, SlotClassification>())
    : new Map<string, SlotClassification>();
  const classifyCtx = { rules, classifications: classMap };
  const out: EligibleAppointment[] = [];

  for (const a of appointments) {
    const slot = a.slot as Record<string, unknown> | null | undefined;
    const patient = a.patient as Record<string, unknown> | null | undefined;
    const startsAt = (slot?.starts_at as string | undefined) ?? null;
    if (!startsAt || Date.parse(startsAt) <= now.getTime()) continue;
    const { kind: slotKind, serviceLabel, professionalName } = await classifyAppointmentSlot(deps, slot, classifyCtx);
    if (kindToCampaign(slotKind) !== kind) continue;
    const phone = patientPhoneDigits(patient);
    out.push({
      patientId: String(patient?.id ?? a.patient_id ?? ""),
      jid: whatsappJidFromDigits(phone),
      patientName: (patient?.full_name as string | null) ?? null,
      phoneDigits: phone,
      campaignOptOut: patient?.campaign_opt_out === true,
      appointmentKey: String(a.source_appointment_key ?? a.id ?? ""),
      slotId: (slot?.id as string | null) ?? null,
      startsAt,
      serviceLabel,
      professionalId: (slot?.professional_id as string | null) ?? null,
      professionalName,
      kind: slotKind,
      source: "XCLINIC",
    });
  }

  // Pedido WA já espelhado por agendamento oficial no mesmo slot +
  // paciente: a versão XCLINIC é a fonte da verdade — sem o dedupe o
  // mesmo lembrete apareceria duas vezes na seleção manual.
  const officialPairs = new Set(
    out.filter(i => i.source === "XCLINIC" && i.slotId && i.patientId)
      .map(i => `${i.patientId}|${i.slotId}`),
  );

  for (const r of requests) {
    const ctx = (r.attendance_context ?? {}) as Record<string, unknown>;
    const isExam = ctx.exam === true;
    if ((kind === "EXAMES") !== isExam) continue;
    const slot = r.slot as Record<string, unknown> | null | undefined;
    const patient = r.patient as Record<string, unknown> | null | undefined;
    const startsAt = (slot?.starts_at as string | undefined) ?? null;
    if (!startsAt || Date.parse(startsAt) <= now.getTime()) continue;
    const reqSlotId = (r.slot_id as string | null) ?? (slot?.id as string | null) ?? null;
    const reqPatientId = String(patient?.id ?? r.patient_id ?? "");
    if (reqSlotId && reqPatientId && officialPairs.has(`${reqPatientId}|${reqSlotId}`)) continue;
    const phone = patientPhoneDigits(patient);
    // Label do serviço: requests WA guardam procedure/specialty no contexto.
    const serviceLabel =
      (typeof ctx.examName === "string" && ctx.examName) ||
      (typeof ctx.specialtyQuery === "string" && ctx.specialtyQuery) ||
      (typeof ctx.procedureName === "string" && ctx.procedureName) ||
      (slot?.service as string | null) ||
      null;
    const reqProfessionalId = (slot?.professional_id as string | null) ?? null;
    const reqProfessionalName =
      (await deps.catalogName(reqProfessionalId).catch(() => null)) ??
      (typeof ctx.professionalName === "string" ? ctx.professionalName : null);
    out.push({
      patientId: String(patient?.id ?? r.patient_id ?? ""),
      jid: whatsappJidFromDigits(phone),
      patientName: (patient?.full_name as string | null) ?? null,
      phoneDigits: phone,
      campaignOptOut: patient?.campaign_opt_out === true,
      appointmentKey: `req:${String(r.id ?? "")}`,
      slotId: reqSlotId,
      startsAt,
      serviceLabel,
      professionalId: reqProfessionalId,
      professionalName: reqProfessionalName,
      kind: isExam ? "EXAME" : "CONSULTA",
      source: "WA_AKG",
    });
  }
  return out;
}

// ---------- Pipeline ----------

const CONFIRM_REPLY =
  "Perfeito! Sua presença está confirmada. Se precisar avisar qualquer imprevisto, responda por aqui que a recepção dá continuidade. \n\n_Proctogastro_";
const RESCHEDULE_REPLY =
  "Certo, vou te encaminhar para a recepção ajustar o melhor horário para você. Um momento. \n\n_Proctogastro_";
const OPTOUT_REPLY =
  "Pronto, você não receberá mais lembretes automáticos da clínica. Se precisar de algo, é só chamar por aqui. \n\n_Proctogastro_";

// Processa respostas do paciente a envios de campanha. Retorna null
// quando a mensagem não é resposta de campanha — o fluxo normal segue.
export async function handleCampaignReply(
  deps: CampaignDeps,
  input: { conversationId: string; message: string },
): Promise<{ text: string; humanHandoff?: boolean } | null> {
  const kind = classifyCampaignReply(input.message);
  if (!kind) return null;
  const recipient = await deps.latestAnsweredRecipient(input.conversationId).catch(() => null);
  if (!recipient) return null;

  if (kind === "OPTOUT") {
    if (recipient.patient_id) await deps.setPatientOptOut(recipient.patient_id, true).catch(() => {});
    await deps.updateRecipient(recipient.id, { status: "SKIPPED", response: "OTHER", responded_at: deps.now().toISOString() }).catch(() => {});
    await deps.recordEvent({ campaignId: recipient.campaign_id, recipientId: recipient.id, event: "CAMPAIGN_OPTOUT", payload: { jid: input.conversationId } }).catch(() => {});
    return { text: OPTOUT_REPLY };
  }

  const responseMap: Record<string, CampaignResponse> = {
    CONFIRM: "CONFIRMED",
    CANNOT_ATTEND: "CANNOT_ATTEND",
    RESCHEDULE: "RESCHEDULE",
    HUMAN: "HUMAN",
  };
  const response = responseMap[kind];
  await deps.updateRecipient(recipient.id, {
    status: "RESPONDED",
    response,
    responded_at: deps.now().toISOString(),
  }).catch(() => {});
  await deps.recordEvent({
    campaignId: recipient.campaign_id,
    recipientId: recipient.id,
    event: "CAMPAIGN_RESPONSE",
    payload: { response, jid: input.conversationId, appointmentKey: recipient.appointment_key },
  }).catch(() => {});

  if (kind === "HUMAN") {
    // Prioridade humana: o fluxo normal assume a partir daqui.
    return { text: "Claro! Vou te encaminhar para um atendente da recepção. Um momento. \n\n_Proctogastro_", humanHandoff: true };
  }
  if (kind === "RESCHEDULE") {
    await deps.recordEvent({
      campaignId: recipient.campaign_id,
      recipientId: recipient.id,
      event: "RECEPTION_NOTICE",
      payload: { reason: "reschedule_request", appointmentKey: recipient.appointment_key },
    }).catch(() => {});
    return { text: RESCHEDULE_REPLY, humanHandoff: true };
  }
  if (kind === "CANNOT_ATTEND") {
    await deps.recordEvent({
      campaignId: recipient.campaign_id,
      recipientId: recipient.id,
      event: "RECEPTION_NOTICE",
      payload: { reason: "cannot_attend", appointmentKey: recipient.appointment_key },
    }).catch(() => {});
    return {
      text: cancellationText({
        patientName: recipient.patient_name ?? "",
        kind: recipient.appointment_kind === "EXAMES" ? "exame" : "consulta",
        serviceLabel: recipient.service_label ?? (recipient.appointment_kind === "EXAMES" ? "Exame" : "Consulta"),
        professionalName: recipient.professional_name,
        startsAt: recipient.scheduled_for ?? "",
      }),
    };
  }
  return { text: CONFIRM_REPLY };
}

// Coleta elegíveis e enfileira (PENDING) — idempotente via
// idempotency_key única. Destinatários já RESPONDED/SENT/SKIPPED
// não voltam para a fila.
export async function collectCampaignRecipients(
  deps: CampaignDeps,
  campaign: CampaignRow,
  opts?: { appointmentKeys?: string[]; initialStatus?: RecipientStatus; immediate?: boolean; customMessage?: string },
): Promise<{ collected: number; skipped: number }> {
  const config = normalizeCampaignConfig(campaign.config);
  const now = deps.now();
  const eligible = await collectEligible(deps, campaign.kind, now);
  const existing = await deps.listRecipients(campaign.id).catch(() => [] as CampaignRecipientRow[]);
  const existingKeys = new Set(existing.map(r => r.idempotency_key));
  const horizon = now.getTime() + config.leadMinutes * 60_000;

  const rows: Array<Record<string, unknown>> = [];
  let skipped = 0;
  for (const item of eligible) {
    if (opts?.appointmentKeys && !opts.appointmentKeys.includes(item.appointmentKey)) continue;
    // immediate (fila manual confirmada): envia assim que as regras de
    // intervalo/limite permitirem, sem esperar a antecedência configurada.
    const scheduledFor = opts?.immediate
      ? null
      : item.startsAt
        ? new Date(Date.parse(item.startsAt) - config.leadMinutes * 60_000).toISOString()
        : null;
    // Fora da janela de antecedência: ainda não é hora de lembrar.
    if (scheduledFor && Date.parse(scheduledFor) > now.getTime()) continue;
    // Além do horizonte da campanha: agenda distante demais (modo manual
    // com seleção explícita ignora o horizonte — o admin decide).
    if (!opts?.immediate && item.startsAt && Date.parse(item.startsAt) > horizon) continue;
    if (!item.jid || !item.patientId) { skipped++; continue; }
    if (item.campaignOptOut) { skipped++; continue; }
    const key = `wa-camp:${campaign.id}:${item.patientId}:${item.slotId ?? item.appointmentKey}`;
    if (existingKeys.has(key)) continue;
    // Mensagem gerada na coleta — carrega a data/hora real do
    // agendamento e já serve de prévia ao administrador. Alerta
    // personalizado (seleção manual) substitui o template padrão.
    const custom = opts?.customMessage?.trim();
    const messageText = custom
      ? renderCustomCampaignMessage(custom, item)
      : await renderCampaignMessage(deps, {
          kind: item.kind,
          appointmentKind: campaign.kind,
          patientName: item.patientName,
          serviceLabel: item.serviceLabel,
          professionalName: item.professionalName,
          startsAt: item.startsAt,
        }).catch(() => null);
    rows.push({
      clinic_id: campaign.clinic_id,
      campaign_id: campaign.id,
      patient_id: item.patientId,
      jid: item.jid,
      patient_name: item.patientName,
      appointment_key: item.appointmentKey,
      appointment_kind: campaign.kind,
      slot_id: item.slotId,
      scheduled_for: scheduledFor,
      service_label: item.serviceLabel,
      professional_name: item.professionalName,
      message_text: messageText,
      status: opts?.initialStatus ?? "PENDING",
      idempotency_key: key,
    });
    existingKeys.add(key);
  }
  if (rows.length) {
    // Upsert por idempotency_key — ignora conflito ( PostgREST não tem
    // upsert parcial; inserimos e conflitos são tolerados como duplicata ).
    await deps.upsertRecipients(rows).catch(async () => {
      for (const row of rows) {
        await deps.upsertRecipients([row]).catch(() => {});
      }
    });
    await deps.recordEvent({ campaignId: campaign.id, event: "CAMPAIGN_COLLECTED", payload: { count: rows.length, skipped } }).catch(() => {});
  }
  return { collected: rows.length, skipped };
}

// Dispara envios devidos. Regras: janela/horário/dias, intervalo
// mínimo entre mensagens, limite por hora, tentativas máximas,
// opt-out re-checado no envio, idempotência via sendManuallyOnce.
// Reenfileira um destinatário já processado (SENT/FAILED/etc.) com a
// mensagem regenerada pelo template atual. A idempotency_key recebe um
// sufixo novo — a anterior já tem recibo "sent" no journal e seria
// descartada como duplicate/conflito sem entregar.
export async function resendCampaignRecipient(
  deps: CampaignDeps,
  campaign: CampaignRow,
  recipientId: string,
): Promise<{ ok: boolean; error?: string }> {
  const recipients = await deps.listRecipients(campaign.id).catch(() => [] as CampaignRecipientRow[]);
  const r = recipients.find(x => x.id === recipientId);
  if (!r) return { ok: false, error: "Destinatário não encontrado." };
  if (!r.jid) return { ok: false, error: "Destinatário sem JID válido." };

  const config = normalizeCampaignConfig(campaign.config);
  let startsAt: string | null = null;
  if (r.slot_id && deps.slotStart) startsAt = await deps.slotStart(r.slot_id).catch(() => null);
  if (!startsAt && r.scheduled_for) {
    startsAt = new Date(Date.parse(r.scheduled_for) + config.leadMinutes * 60_000).toISOString();
  }
  const messageText = await renderCampaignMessage(deps, {
    kind: r.appointment_kind === "EXAMES" ? "EXAME" : "CONSULTA",
    appointmentKind: r.appointment_kind,
    patientName: r.patient_name,
    serviceLabel: r.service_label,
    professionalName: r.professional_name,
    startsAt,
  }).catch(() => r.message_text);

  await deps.updateRecipient(r.id, {
    status: "QUEUED",
    message_text: messageText,
    idempotency_key: `${r.idempotency_key}:r${deps.now().getTime().toString(36)}`,
    last_error: null,
  });
  await deps.recordEvent({
    campaignId: campaign.id,
    recipientId: r.id,
    event: "CAMPAIGN_RESEND_QUEUED",
    payload: { jid: r.jid },
  }).catch(() => {});
  return { ok: true };
}

export async function dispatchCampaign(
  deps: CampaignDeps,
  campaign: CampaignRow,
  opts?: { ignoreWindow?: boolean; recipientIds?: string[] },
): Promise<{ sent: number; failed: number; skipped: number }> {
  const out = { sent: 0, failed: 0, skipped: 0 };
  if (!campaign.enabled) return out;
  const config = normalizeCampaignConfig(campaign.config);
  const sessionId = campaign.session_id;
  if (!sessionId) { out.skipped++; return out; }

  const now = deps.now();
  // ignoreWindow: disparo manual confirmado pelo administrador — a janela
  // de horário/dias continua valendo apenas no modo automático.
  if (!opts?.ignoreWindow && !withinSendWindow(config, now)) return out;

  // AUTO: coleta elegíveis antes de enviar.
  if (campaign.mode === "AUTO") {
    await collectCampaignRecipients(deps, campaign).catch(() => {});
  }

  const recipients = await deps.listRecipients(campaign.id, ["PENDING", "QUEUED"]).catch(() => [] as CampaignRecipientRow[]);
  const wanted = opts?.recipientIds?.length ? new Set(opts.recipientIds) : null;
  const due = recipients
    .filter(r => r.jid && r.status !== "SKIPPED")
    .filter(r => !wanted || wanted.has(r.id))
    .filter(r => !r.scheduled_for || Date.parse(r.scheduled_for) <= now.getTime())
    .sort((a, b) => (a.scheduled_for ?? "").localeCompare(b.scheduled_for ?? ""));

  // Intervalo mínimo e limite por hora medidos sobre sent_at reais.
  const sentRecent = recipients
    .filter(r => r.sent_at && Date.parse(r.sent_at) > now.getTime() - 3600_000)
    .map(r => Date.parse(r.sent_at as string));
  const lastSentMs = recipients
    .map(r => r.sent_at)
    .filter((x): x is string => !!x)
    .sort()
    .at(-1);
  let lastSentAtMs = lastSentMs ? Date.parse(lastSentMs) : 0;

  for (const r of due) {
    if (out.sent + out.failed >= config.maxPerHour) break;
    if (lastSentAtMs && now.getTime() - lastSentAtMs < config.minIntervalSeconds * 1000) break;
    if (sentRecent.length >= config.maxPerHour) break;
    if (r.attempts >= config.maxAttempts) {
      await deps.updateRecipient(r.id, { status: "FAILED", last_error: "max_attempts" }).catch(() => {});
      out.failed++;
      continue;
    }
    // Opt-out re-checado no envio — paciente pode ter pedido depois
    // da coleta.
    if (r.patient_id) {
      const patient = await deps.findPatientByJid(r.jid ?? "").catch(() => null);
      if (patient?.campaign_opt_out) {
        await deps.updateRecipient(r.id, { status: "SKIPPED", last_error: "opt_out" }).catch(() => {});
        out.skipped++;
        continue;
      }
    }
    // message_text foi gerada na coleta com a data/hora real. Fallback
    // para registros antigos/manuais: reconstrói starts_at a partir de
    // scheduled_for + leadMinutes.
    let finalText = r.message_text;
    if (!finalText) {
      const startsAt = r.scheduled_for
        ? new Date(Date.parse(r.scheduled_for) + config.leadMinutes * 60_000).toISOString()
        : null;
      finalText = await renderCampaignMessage(deps, {
        kind: r.appointment_kind === "EXAMES" ? "EXAME" : "CONSULTA",
        appointmentKind: r.appointment_kind,
        patientName: r.patient_name,
        serviceLabel: r.service_label,
        professionalName: r.professional_name,
        startsAt,
      }).catch(() => null);
    }
    if (!finalText) {
      await deps.updateRecipient(r.id, { status: "FAILED", last_error: "message_generation" }).catch(() => {});
      out.failed++;
      continue;
    }
    try {
      // Fingerprint estável por mensagem: NÃO inclui recipient.id —
      // recoleta do mesmo agendamento gera novo recipient com a mesma
      // idempotency_key e o journal rejeitaria como conflito.
      const fp = `${campaign.id}|${r.jid}|${finalText}`;
      await deps.sendWhatsApp({
        sessionId,
        jid: r.jid as string,
        text: finalText,
        idempotencyKey: r.idempotency_key,
        fingerprint: fp,
      });
      await deps.updateRecipient(r.id, {
        status: "SENT",
        message_text: finalText,
        sent_at: now.toISOString(),
        attempts: r.attempts + 1,
        last_error: null,
      }).catch(() => {});
      await deps.recordEvent({ campaignId: campaign.id, recipientId: r.id, event: "CAMPAIGN_SENT", payload: { jid: r.jid } }).catch(() => {});
      out.sent++;
      lastSentAtMs = now.getTime();
      sentRecent.push(now.getTime());
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Sessão WhatsApp ausente neste app (campanha pertence a outra
      // instância): transitório — não incrementa attempts nem falha.
      if (msg === "whatsapp_session_unavailable") { out.skipped++; continue; }
      const uncertain = /UNKNOWN|uncertain/i.test(msg);
      const attempts = r.attempts + 1;
      const exhausted = attempts >= config.maxAttempts || config.failurePolicy === "skip";
      await deps.updateRecipient(r.id, {
        status: exhausted ? "FAILED" : "QUEUED",
        attempts,
        last_error: msg.slice(0, 300),
      }).catch(() => {});
      await deps.recordEvent({
        campaignId: campaign.id, recipientId: r.id,
        event: exhausted ? "CAMPAIGN_SEND_FAILED" : "CAMPAIGN_SEND_RETRY",
        payload: { error: msg.slice(0, 300), uncertain, attempt: attempts },
      }).catch(() => {});
      if (exhausted) out.failed++; else out.skipped++;
      if (uncertain) break; // resultado incerto: não arrisca duplicata no mesmo ciclo
    }
  }
  return out;
}

export async function runCampaignDispatcher(deps: CampaignDeps): Promise<void> {
  const campaigns = await deps.listCampaigns().catch(() => [] as CampaignRow[]);
  for (const c of campaigns) {
    if (!c.enabled) continue;
    await dispatchCampaign(deps, c).catch(e => {
      logger.warn("Campaign", "dispatch falhou", { kind: c.kind, error: e instanceof Error ? e.message : String(e) });
    });
  }
}
