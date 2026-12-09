import { store, rpc, storeConfigured, clinicId, scope, StoreError } from "../supabase/store";
import { upsertSlot, isOriginProfessional, type ClinicSlot } from "./agenda-store";
import { logger } from "../logger";

// ============================================================
// slot-agenda.ts — agenda dinâmica WA-AKG
//
// Overlay de classificação por horário + programação semanal.
// A classificação do atendente é autoritativa e NUNCA é sobrescrita
// pelo sync do espelho (clinic_slots.status/service continuam sendo
// dados da origem; a disponibilidade efetiva = status AVAILABLE
// filtrado pela classificação vigente).
//
// Auditoria: append-only em clinic_attendance_results
// (session_id='clinic-agenda'), mesmo padrão da recepção.
// ============================================================

export type SlotKind = "CONSULTA" | "EXAME" | "PROCEDIMENTO" | "CIRURGIA" | "BLOQUEADO";
export const SLOT_KINDS: SlotKind[] = ["CONSULTA", "EXAME", "PROCEDIMENTO", "CIRURGIA", "BLOQUEADO"];
// Tipos que exigem/permitem procedimento específico do catálogo.
const PROCEDURE_KINDS = new Set<SlotKind>(["EXAME", "PROCEDIMENTO"]);

export type SlotClassification = {
  id: string;
  clinic_id: string;
  slot_id: string;
  classification: SlotKind;
  procedure_id: string | null;
  duration_minutes?: number | null;
  note: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ScheduleRule = {
  id: string;
  clinic_id: string;
  professional_id: string;
  weekday: number;
  window_start: string; // "HH:MM:SS"
  window_end: string;
  classification: Exclude<SlotKind, "BLOQUEADO">;
  procedure_id: string | null;
  duration_minutes: number | null;
  interval_minutes: number | null;
  active: boolean;
  valid_from?: string | null;
  valid_to?: string | null;
  note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

const CLASSIFICATION_SELECT = "id,clinic_id,slot_id,classification,procedure_id,note,updated_by,created_at,updated_at";
const RULE_SELECT = "id,clinic_id,professional_id,weekday,window_start,window_end,classification,procedure_id,duration_minutes,interval_minutes,active,note,created_by,created_at,updated_at";

// ---------- Colunas opcionais da agenda unificada ----------
// A migration 202612100001 adiciona valid_from/valid_to em
// clinic_schedule_rules e duration_minutes em
// clinic_slot_classifications. Sem ela o sistema opera no modo
// legado — a capacidade é detectada uma vez por processo e nunca
// quebra o funcionamento atual.

let optionalCols: Promise<{ ruleValidity: boolean; classDuration: boolean }> | null = null;
function optionalColumns() {
  optionalCols ??= (async () => {
    const probe = async (table: string, col: string) => {
      try {
        await store<unknown[]>(`${table}?${scope({ select: col, limit: "1" })}`, { method: "GET" });
        return true;
      } catch {
        return false;
      }
    };
    const [ruleValidity, classDuration] = await Promise.all([
      probe("clinic_schedule_rules", "valid_from"),
      probe("clinic_slot_classifications", "duration_minutes"),
    ]);
    return { ruleValidity, classDuration };
  })();
  return optionalCols;
}

function classificationSelect(withDuration: boolean): string {
  return withDuration
    ? "id,clinic_id,slot_id,classification,procedure_id,duration_minutes,note,updated_by,created_at,updated_at"
    : CLASSIFICATION_SELECT;
}

function ruleSelect(withValidity: boolean): string {
  return withValidity
    ? `${RULE_SELECT},valid_from,valid_to`
    : RULE_SELECT;
}

function configured() {
  return storeConfigured();
}

// ---------- Classificação efetiva ----------

// Deriva a classe a partir do serviço espelhado ("CONSULTATION: ...",
// "EXAM: ..."). Retorna null quando o serviço não declara classe —
// slots WA_AKG gerados por regra sempre têm classificação própria.
export function deriveSlotKind(service: string | null | undefined): SlotKind | null {
  const prefix = (service ?? "").split(":", 1)[0].trim().toUpperCase();
  if (prefix === "CONSULTATION" || prefix === "CONSULTA") return "CONSULTA";
  if (prefix === "EXAM" || prefix === "EXAME") return "EXAME";
  if (prefix === "PROCEDURE" || prefix === "PROCEDIMENTO") return "PROCEDIMENTO";
  if (prefix === "SURGERY" || prefix === "CIRURGIA") return "CIRURGIA";
  return null;
}

// Classe efetiva de oferta: override do atendente > derivada do serviço.
// BLOQUEADO nunca é ofertável; null = classe indeterminada (tratado
// como não-consulta pela IA — nunca é oferecido para consulta).
export function effectiveSlotKind(
  slot: { service?: string | null },
  override?: Pick<SlotClassification, "classification"> | null,
): SlotKind | null {
  return override?.classification ?? deriveSlotKind(slot.service);
}

// Um slot é ofertável para o tipo pedido somente quando a classe
// efetiva é compatível — BLOBLEADO/indefinido nunca entram.
export function slotOffersKind(kind: SlotKind | null, wanted: SlotKind): boolean {
  if (!kind || kind === "BLOQUEADO") return false;
  if (wanted === "CONSULTA") return kind === "CONSULTA";
  if (wanted === "CIRURGIA") return kind === "CIRURGIA";
  return kind === wanted;
}

// ---------- Leitura ----------

export async function listClassifications(slotIds: string[]): Promise<Map<string, SlotClassification>> {
  const map = new Map<string, SlotClassification>();
  const unique = [...new Set(slotIds.filter(Boolean))];
  const withDuration = (await optionalColumns()).classDuration;
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const rows = await store<SlotClassification[]>(
      `clinic_slot_classifications?${scope({ slot_id: `in.(${chunk.join(",")})`, select: classificationSelect(withDuration) })}`,
      { method: "GET" },
    ).catch(() => [] as SlotClassification[]);
    for (const r of rows) map.set(r.slot_id, r);
  }
  return map;
}

export async function getSlot(slotId: string): Promise<ClinicSlot | null> {
  const rows = await store<Array<ClinicSlot & { professional_id: string | null; specialty_id: string | null }>>(
    `clinic_slots?${scope({ id: `eq.${slotId}`, select: "id,clinic_id,source,source_slot_key,service,starts_at,ends_at,status,professional_id,specialty_id" })}&limit=1`,
    { method: "GET" },
  );
  return rows[0] ?? null;
}

// ---------- Auditoria (append-only) ----------

async function auditClassificationEvent(input: {
  slot: { id: string; professional_id: string | null; starts_at: string };
  action: "SLOT_RECLASSIFIED" | "SLOT_CLASSIFICATION_CLEARED";
  previousKind: SlotKind | null;
  newKind: SlotKind | null;
  previousProcedureId: string | null;
  newProcedureId: string | null;
  note?: string | null;
  actorId: string;
}): Promise<void> {
  await rpc("clinic_record_attendance_result", {
    p_clinic: clinicId(),
    p_session_id: "clinic-agenda",
    p_conversation_id: `agenda-slot:${input.slot.id}`,
    p_request_id: `slotclass:${input.slot.id}:${crypto.randomUUID()}`,
    p_patient_id: null,
    p_result: input.action,
    p_human_handoff: false,
    p_idempotency_key: `slotclass:${input.slot.id}:${Date.now()}:${crypto.randomUUID()}`,
    p_payload: {
      slotId: input.slot.id,
      professionalId: input.slot.professional_id,
      startsAt: input.slot.starts_at,
      previousKind: input.previousKind,
      newKind: input.newKind,
      previousProcedureId: input.previousProcedureId,
      newProcedureId: input.newProcedureId,
      note: input.note ?? null,
      actorId: input.actorId,
      at: new Date().toISOString(),
    },
  }).catch(e => {
    // Auditoria nunca derruba a operação, mas registra o problema.
    logger.error("SlotAgenda", "falha ao auditar classificação", e);
  });
}

export async function listClassificationHistory(slotId: string, limit = 50) {
  const rows = await store<Array<{
    id: string; result: string; payload: Record<string, unknown>; created_at: string;
  }>>(
    `clinic_attendance_results?${scope({
      "payload->>slotId": `eq.${slotId}`,
      select: "id,result,payload,created_at",
      order: "created_at.desc",
    })}&limit=${limit}`,
    { method: "GET" },
  ).catch(() => []);
  return rows.filter(r => r.result.startsWith("SLOT_"));
}

// ---------- Escrita: classificar / limpar ----------

// A programação semanal só pode ser vinculada a médico do cadastro de
// origem (XClinic MEDICOS → source_id "MED:{MEDICOID}"). Registros
// legados PROF:* (demo Professionals) e WAAGK:* são rejeitados — não
// existe cadastro paralelo de médicos no WA-AKG.
async function assertOriginProfessional(professionalId: string): Promise<void> {
  const rows = await store<Array<{ id: string; kind: string; active: boolean; source_id: string | null }>>(
    `clinic_catalog_items?${scope({ id: `eq.${professionalId}`, kind: "eq.PROFESSIONAL", select: "id,kind,active,source_id" })}&limit=1`,
    { method: "GET" },
  );
  const item = rows[0];
  if (!item?.active || !isOriginProfessional(item)) {
    throw new StoreError("Profissional inválido: a programação semanal exige um médico do cadastro de origem (XClinic/MEDICOID).", 400);
  }
}

async function assertProcedure(procedureId: string): Promise<void> {
  const rows = await store<Array<{ id: string; kind: string; active: boolean }>>(
    `clinic_catalog_items?${scope({ id: `eq.${procedureId}`, kind: "eq.PROCEDURE", select: "id,kind,active" })}&limit=1`,
    { method: "GET" },
  );
  if (!rows[0]?.active) throw new StoreError("Procedimento/exame não encontrado no catálogo.", 400);
}

export type ClassifyInput = {
  slotId: string;
  classification: SlotKind;
  procedureId?: string | null;
  durationMinutes?: number | null;
  note?: string | null;
  actorId: string;
};

// Classificação efetiva ANTES da alteração (override ?? derivada do
// serviço) — é o "anterior" registrado na auditoria.
export async function classifySlot(input: ClassifyInput): Promise<{ classification: SlotClassification; previousKind: SlotKind | null }> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  if (!SLOT_KINDS.includes(input.classification)) throw new StoreError("Classificação inválida.", 400);
  const procedureId = input.procedureId ?? null;
  if (PROCEDURE_KINDS.has(input.classification) && procedureId) await assertProcedure(procedureId);
  if (!PROCEDURE_KINDS.has(input.classification)) {
    // CONSULTA/CIRURGIA/BLOQUEADO não carregam procedimento — ignora
    // silenciosamente qualquer valor enviado para não gravar lixo.
  }

  const slot = await getSlot(input.slotId);
  if (!slot) throw new StoreError("Horário não encontrado na agenda.", 404);
  if (["PAST", "CANCELLED"].includes(slot.status)) {
    throw new StoreError("Horário encerrado ou cancelado não pode ser reclassificado.", 409);
  }

  const withDuration = (await optionalColumns()).classDuration;
  const existingRows = await store<SlotClassification[]>(
    `clinic_slot_classifications?${scope({ slot_id: `eq.${input.slotId}`, select: classificationSelect(withDuration) })}&limit=1`,
    { method: "GET" },
  );
  const existing = existingRows[0] ?? null;
  const previousKind = effectiveSlotKind(slot, existing);
  const previousProcedureId = existing?.procedure_id ?? null;

  const body: Record<string, unknown> = {
    classification: input.classification,
    procedure_id: PROCEDURE_KINDS.has(input.classification) ? procedureId : null,
    note: input.note ?? null,
    updated_by: input.actorId,
  };
  if (withDuration) {
    const dur = input.durationMinutes ?? null;
    if (dur !== null && (!Number.isInteger(dur) || dur <= 0)) {
      throw new StoreError("Duração deve ser um inteiro positivo em minutos.", 400);
    }
    body.duration_minutes = dur;
  }

  let row: SlotClassification;
  if (existing) {
    // Concorrência: PATCH condicionado ao updated_at lido — se outro
    // atendente salvou entre a leitura e a escrita, 0 linhas → 409.
    const updated = await store<SlotClassification[]>(
      `clinic_slot_classifications?${scope({ id: `eq.${existing.id}`, updated_at: `eq.${existing.updated_at}`, select: CLASSIFICATION_SELECT })}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
    if (!updated[0]) {
      throw new StoreError("O horário foi alterado por outro usuário. Recarregue e tente novamente.", 409);
    }
    row = updated[0];
  } else {
    // Insert: unique(clinic_id,slot_id) resolve corrida de dois inserts —
    // o segundo recebe 409 do PostgREST (store já converte para StoreError).
    const inserted = await store<SlotClassification[]>(
      `clinic_slot_classifications?on_conflict=clinic_id,slot_id`,
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({
          clinic_id: clinicId(),
          slot_id: input.slotId,
          ...body,
        }),
      },
    );
    row = inserted[0];
  }

  await auditClassificationEvent({
    slot,
    action: "SLOT_RECLASSIFIED",
    previousKind,
    newKind: input.classification,
    previousProcedureId,
    newProcedureId: row.procedure_id,
    note: input.note,
    actorId: input.actorId,
  });
  return { classification: row, previousKind };
}

// Remove o override — o slot volta à classe derivada do serviço de origem.
export async function clearSlotClassification(input: { slotId: string; actorId: string; note?: string | null }) {
  const slot = await getSlot(input.slotId);
  if (!slot) throw new StoreError("Horário não encontrado na agenda.", 404);
  const existingRows = await store<SlotClassification[]>(
    `clinic_slot_classifications?${scope({ slot_id: `eq.${input.slotId}`, select: CLASSIFICATION_SELECT })}&limit=1`,
    { method: "GET" },
  );
  const existing = existingRows[0] ?? null;
  if (!existing) return { cleared: false as const };
  const deleted = await store<SlotClassification[]>(
    `clinic_slot_classifications?${scope({ id: `eq.${existing.id}`, updated_at: `eq.${existing.updated_at}`, select: "id" })}`,
    { method: "DELETE" },
  );
  if (!deleted[0]) {
    throw new StoreError("O horário foi alterado por outro usuário. Recarregue e tente novamente.", 409);
  }
  await auditClassificationEvent({
    slot,
    action: "SLOT_CLASSIFICATION_CLEARED",
    previousKind: existing.classification,
    newKind: deriveSlotKind(slot.service),
    previousProcedureId: existing.procedure_id,
    newProcedureId: null,
    note: input.note,
    actorId: input.actorId,
  });
  return { cleared: true as const };
}

// ---------- Programação semanal ----------

export async function listScheduleRules(input: { professionalId?: string; activeOnly?: boolean } = {}): Promise<ScheduleRule[]> {
  const filters = [scope({ select: ruleSelect((await optionalColumns()).ruleValidity), order: "weekday.asc,window_start.asc" })];
  if (input.professionalId) filters.push(`professional_id=eq.${input.professionalId}`);
  if (input.activeOnly) filters.push("active=eq.true");
  return store<ScheduleRule[]>(`clinic_schedule_rules?${filters.join("&")}`, { method: "GET" });
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export type ScheduleRuleInput = {
  id?: string;
  professionalId: string;
  weekday: number;
  windowStart: string; // "HH:MM"
  windowEnd: string;
  classification: Exclude<SlotKind, "BLOQUEADO">;
  procedureId?: string | null;
  durationMinutes?: number | null;
  intervalMinutes?: number | null;
  validFrom?: string | null;
  validTo?: string | null;
  active?: boolean;
  note?: string | null;
  actorId: string;
};

export async function upsertScheduleRule(input: ScheduleRuleInput): Promise<ScheduleRule> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) {
    throw new StoreError("Dia da semana inválido (0=domingo … 6=sábado).", 400);
  }
  if (!TIME_RE.test(input.windowStart) || !TIME_RE.test(input.windowEnd)) {
    throw new StoreError("Janela inválida — use HH:MM.", 400);
  }
  if (input.windowStart >= input.windowEnd) throw new StoreError("Início da janela deve ser antes do fim.", 400);
  if (!["CONSULTA", "EXAME", "PROCEDIMENTO", "CIRURGIA"].includes(input.classification)) {
    throw new StoreError("Classificação de regra inválida.", 400);
  }
  const procedureId = input.procedureId ?? null;
  if (["EXAME", "PROCEDIMENTO"].includes(input.classification)) {
    if (!procedureId) throw new StoreError("Informe o exame/procedimento específico.", 400);
    await assertProcedure(procedureId);
  }
  const duration = input.durationMinutes ?? null;
  const interval = input.intervalMinutes ?? null;
  if (duration !== null && (!Number.isInteger(duration) || duration <= 0)) {
    throw new StoreError("Duração deve ser um inteiro positivo em minutos.", 400);
  }
  if (interval !== null && (!Number.isInteger(interval) || interval < 0)) {
    throw new StoreError("Intervalo deve ser um inteiro >= 0 em minutos.", 400);
  }
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const validFrom = input.validFrom ?? null;
  const validTo = input.validTo ?? null;
  if (validFrom && !DATE_RE.test(validFrom)) throw new StoreError("Data inicial de validade inválida (YYYY-MM-DD).", 400);
  if (validTo && !DATE_RE.test(validTo)) throw new StoreError("Data final de validade inválida (YYYY-MM-DD).", 400);
  if (validFrom && validTo && validFrom > validTo) throw new StoreError("Validade: início deve ser anterior ao fim.", 400);
  // Profissional precisa ser médico do cadastro de origem (MED:*).
  await assertOriginProfessional(input.professionalId);

  const body = {
    professional_id: input.professionalId,
    weekday: input.weekday,
    window_start: input.windowStart.length === 5 ? `${input.windowStart}:00` : input.windowStart,
    window_end: input.windowEnd.length === 5 ? `${input.windowEnd}:00` : input.windowEnd,
    classification: input.classification,
    procedure_id: ["EXAME", "PROCEDIMENTO"].includes(input.classification) ? procedureId : null,
    duration_minutes: duration,
    interval_minutes: interval,
    active: input.active ?? true,
    note: input.note ?? null,
    created_by: input.actorId,
  };
  if ((await optionalColumns()).ruleValidity) {
    (body as Record<string, unknown>).valid_from = validFrom;
    (body as Record<string, unknown>).valid_to = validTo;
  }

  if (input.id) {
    const updated = await store<ScheduleRule[]>(
      `clinic_schedule_rules?${scope({ id: `eq.${input.id}`, select: ruleSelect((await optionalColumns()).ruleValidity) })}`,
      { method: "PATCH", body: JSON.stringify(body) },
    );
    if (!updated[0]) throw new StoreError("Programação não encontrada.", 404);
    return updated[0];
  }
  const inserted = await store<ScheduleRule[]>(
    "clinic_schedule_rules",
    { method: "POST", body: JSON.stringify({ clinic_id: clinicId(), ...body }) },
  );
  return inserted[0];
}

export async function deactivateScheduleRule(id: string): Promise<void> {
  const rows = await store<ScheduleRule[]>(
    `clinic_schedule_rules?${scope({ id: `eq.${id}`, select: "id" })}`,
    { method: "PATCH", body: JSON.stringify({ active: false }) },
  );
  if (!rows[0]) throw new StoreError("Programação não encontrada.", 404);
}

// ---------- Materialização de slots a partir das regras ----------
// Só gera quando duration_minutes está configurada — sem duração real
// confirmada, nenhuma oferta é criada (regra do produto).
// Slots gerados usam source='WA_AKG' e nunca colidem com o espelho.

const KIND_SERVICE_LABEL: Record<string, string> = {
  CONSULTA: "CONSULTATION",
  EXAME: "EXAM",
  PROCEDIMENTO: "PROCEDURE",
  CIRURGIA: "SURGERY",
};

function weekdayInBelem(dateISO: string): number {
  // dateISO = "YYYY-MM-DD" — meio-dia local evita borda de fuso.
  const d = new Date(`${dateISO}T12:00:00-03:00`);
  return d.getUTCDay(); // -03:00 fixo → getUTCDay equivale ao dia civil local
}

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function minutesToHHMM(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function slotIso(dateISO: string, minutesOfDay: number, addMinutes = 0): string {
  const total = minutesOfDay + addMinutes;
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${dateISO}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00-03:00`;
}

export type MaterializeResult = {
  date: string;
  generated: number;
  skippedNoDuration: number;
  skippedRules: string[];
};

export type MaterializeRangeResult = {
  from: string;
  to: string;
  days: number;
  generated: number;
  skippedNoDuration: number;
  skippedRules: string[];
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 92;

function addDaysISO(dateISO: string, days: number): string {
  const d = new Date(`${dateISO}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Gera slots para todos os dias do período — as regras semanais já
// filtram pelo weekday de cada data, então um intervalo cobre todos
// os dias de atendimento do profissional sem cadastro extra.
export async function materializeScheduleRange(fromISO: string, toISO: string): Promise<MaterializeRangeResult> {
  if (!DATE_RE.test(fromISO) || !DATE_RE.test(toISO)) throw new StoreError("Datas inválidas (YYYY-MM-DD).", 400);
  if (fromISO > toISO) throw new StoreError("A data inicial deve ser anterior à final.", 400);
  const days = Math.round((Date.parse(`${toISO}T12:00:00Z`) - Date.parse(`${fromISO}T12:00:00Z`)) / 86400000) + 1;
  if (days > MAX_RANGE_DAYS) throw new StoreError(`Período máximo de ${MAX_RANGE_DAYS} dias.`, 400);
  const total: MaterializeRangeResult = { from: fromISO, to: toISO, days, generated: 0, skippedNoDuration: 0, skippedRules: [] };
  for (let i = 0; i < days; i++) {
    const day = addDaysISO(fromISO, i);
    const r = await materializeScheduleDay(day);
    total.generated += r.generated;
    total.skippedNoDuration += r.skippedNoDuration;
    total.skippedRules.push(...r.skippedRules.map(s => `${day}: ${s}`));
  }
  return total;
}

export async function materializeScheduleDay(dateISO: string): Promise<MaterializeResult> {
  const result: MaterializeResult = { date: dateISO, generated: 0, skippedNoDuration: 0, skippedRules: [] };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) throw new StoreError("Data inválida (YYYY-MM-DD).", 400);
  const weekday = weekdayInBelem(dateISO);
  const rules = (await listScheduleRules({ activeOnly: true })).filter(r => r.weekday === weekday);
  if (!rules.length) return result;

  // Nomes, identidade de origem e vínculos de especialidade para compor o
  // rótulo, validar que a regra está vinculada a médico MED:* e carimbar
  // specialty_id no slot — sem ele o horário nunca entra na oferta da IA.
  // Regras legadas apontando para PROF:/WAAGK: nunca materializam.
  const catalog = await store<Array<{ id: string; kind: string; name: string; source: string; source_id: string | null; professional_id: string | null; specialty_id: string | null; attributes: Record<string, unknown> | null }>>(
    `clinic_catalog_items?${scope({ select: "id,kind,name,source,source_id,professional_id,specialty_id,attributes", active: "eq.true" })}`,
    { method: "GET" },
  ).catch(() => [] as Array<{ id: string; kind: string; name: string; source: string; source_id: string | null; professional_id: string | null; specialty_id: string | null; attributes: Record<string, unknown> | null }>);
  const nameOf = new Map(catalog.map(c => [c.id, c.name]));
  const catalogById = new Map(catalog.map(c => [c.id, c]));
  // Especialidade do procedimento (EXAME/PROCEDIMENTO) e especialidade
  // padrão do médico (vínculo PROFESSIONAL_SPECIALTY com padrao="S").
  const specByProcedure = new Map(catalog.filter(c => c.kind === "PROCEDURE" && c.specialty_id).map(c => [c.id, c.specialty_id as string]));
  const specByProfessional = new Map<string, string>();
  for (const link of catalog.filter(c => c.kind === "PROFESSIONAL_SPECIALTY" && c.professional_id && c.specialty_id)) {
    const pid = link.professional_id as string;
    const sid = link.specialty_id as string;
    const isPadrao = (link.attributes as { padrao?: string } | null)?.padrao === "S";
    if (isPadrao || !specByProfessional.has(pid)) specByProfessional.set(pid, sid);
  }

  for (const rule of rules) {
    const ruleProfessional = catalogById.get(rule.professional_id);
    if (!ruleProfessional || !isOriginProfessional(ruleProfessional)) {
      result.skippedRules.push(`${rule.id}: profissional sem identidade MED de origem`);
      continue;
    }
    // Agenda unificada: médico com livro real no XClinic não recebe
    // slots WA_AKG paralelos — a regra classifica dinamicamente os
    // slots XCLINIC existentes (effectiveKindForSlot/ruleMatchesSlot).
    if (ruleProfessional.source === "XCLINIC") {
      result.skippedRules.push(`${rule.id}: médico XClinic real — classificação aplicada direto nos horários sincronizados`);
      continue;
    }
    if (rule.duration_minutes == null) {
      result.skippedNoDuration++;
      result.skippedRules.push(`${rule.id}: duração não configurada`);
      continue;
    }
    const procName = rule.procedure_id ? nameOf.get(rule.procedure_id) : null;
    const service = `${KIND_SERVICE_LABEL[rule.classification] ?? rule.classification}: ${procName ?? nameOf.get(rule.professional_id) ?? "Atendimento"}`;
    const ruleSpecialtyId = (rule.procedure_id ? specByProcedure.get(rule.procedure_id) : undefined)
      ?? specByProfessional.get(rule.professional_id)
      ?? undefined;
    const step = rule.duration_minutes + (rule.interval_minutes ?? 0);
    const winStart = hhmmToMinutes(rule.window_start.slice(0, 5));
    const winEnd = hhmmToMinutes(rule.window_end.slice(0, 5));
    for (let start = winStart; start + rule.duration_minutes <= winEnd; start += step) {
      const startsAt = slotIso(dateISO, start);
      const endsAt = slotIso(dateISO, start + rule.duration_minutes);
      const sourceSlotKey = `WAAGK:${rule.id}:${dateISO}:${minutesToHHMM(start)}`;
      try {
        const slot = await upsertSlot({
          source: "WA_AKG",
          sourceSlotKey,
          professionalId: rule.professional_id,
          specialtyId: ruleSpecialtyId,
          service,
          startsAt,
          endsAt,
          status: "AVAILABLE",
          isLocalRequest: false,
        });
        // Classificação automática SOMENTE se o slot ainda não tem
        // override — ajuste manual do atendente nunca é sobrescrito
        // pela materialização.
        const existing = await store<SlotClassification[]>(
          `clinic_slot_classifications?${scope({ slot_id: `eq.${slot.id}`, select: "id" })}&limit=1`,
          { method: "GET" },
        ).catch(() => [] as SlotClassification[]);
        if (!existing[0]) {
          await store("clinic_slot_classifications", {
            method: "POST",
            body: JSON.stringify({
              clinic_id: clinicId(),
              slot_id: slot.id,
              classification: rule.classification,
              procedure_id: rule.procedure_id,
              note: `gerado por regra ${rule.id}`,
              updated_by: "schedule-materializer",
            }),
          }).catch(() => {}); // corrida de inserção → ignora (unique)
        }
        result.generated++;
      } catch (e) {
        logger.warn("SlotAgenda", `falha ao materializar slot ${sourceSlotKey}`, e);
        result.skippedRules.push(`${sourceSlotKey}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return result;
}

// ---------- Catálogo WA_AKG (exames/procedimentos/especialidades) ----------
// Médicos NÃO são cadastráveis aqui: a identidade oficial vem
// exclusivamente do MEDICOS do XClinic (sync → source_id "MED:*").

export async function createCatalogItem(input: {
  kind: "PROCEDURE" | "SPECIALTY";
  name: string;
  code?: string;
  specialtyId?: string;
  attributes?: Record<string, unknown>;
  actorId: string;
}) {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const slug = input.name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  if (!slug) throw new StoreError("Nome inválido.", 400);
  const kindPrefix = input.kind === "PROCEDURE" ? "PROC" : "ESPEC";
  const rows = await store<Array<{ id: string; kind: string; name: string }>>(
    `clinic_catalog_items?${scope({ kind: `eq.${input.kind}`, name: `eq.${input.name}`, select: "id,kind,name" })}&limit=1`,
    { method: "GET" },
  );
  if (rows[0]) return { item: rows[0], created: false as const };
  const inserted = await store<Array<{ id: string; kind: string; name: string }>>(
    "clinic_catalog_items",
    {
      method: "POST",
      body: JSON.stringify({
        clinic_id: clinicId(),
        kind: input.kind,
        source: "WA_AKG",
        source_id: `WAAGK:${kindPrefix}:${slug}`,
        code: input.code ?? null,
        name: input.name,
        specialty_id: input.specialtyId ?? null,
        attributes: { fixtureOnly: false, ...(input.attributes ?? {}), createdBy: input.actorId },
        active: true,
      }),
    },
  );
  return { item: inserted[0], created: true as const };
}

// Vínculo médico ↔ especialidade (kind=PROFESSIONAL_SPECIALTY).
// Nunca infere por nome — exige os dois ids validados no catálogo.
// Idempotente: mesmo par profissional+especialidade retorna o vínculo
// existente; se padrao divergir, atualiza. Apenas UM vínculo por
// médico pode ter attributes.padrao='S' — marcar um novo padrão
// rebaixa os demais do mesmo profissional.
async function unsetOtherDefaults(professionalId: string, keepId: string, actorId: string) {
  const links = await store<Array<{ id: string; attributes: Record<string, unknown> | null }>>(
    `clinic_catalog_items?${scope({ kind: "eq.PROFESSIONAL_SPECIALTY", professional_id: `eq.${professionalId}`, select: "id,attributes" })}`,
    { method: "GET" },
  );
  for (const l of links) {
    if (l.id === keepId) continue;
    const attrs = (l.attributes ?? {}) as Record<string, unknown>;
    if (attrs.padrao !== "S") continue;
    await store(`clinic_catalog_items?id=eq.${l.id}`, {
      method: "PATCH",
      body: JSON.stringify({ attributes: { ...attrs, padrao: "N", updatedBy: actorId } }),
    });
  }
}

export async function linkProfessionalSpecialty(input: {
  professionalId: string;
  specialtyId: string;
  padrao?: boolean;
  actorId: string;
}) {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const select = "id,kind,name,source,source_id,professional_id,specialty_id,active,attributes";
  const [profs, specs, existing] = await Promise.all([
    store<Array<{ id: string; kind: string; name: string; source: string; source_id: string; active: boolean }>>(
      `clinic_catalog_items?${scope({ id: `eq.${input.professionalId}`, kind: "eq.PROFESSIONAL", select })}&limit=1`,
      { method: "GET" },
    ),
    store<Array<{ id: string; kind: string; name: string; source: string; source_id: string; active: boolean }>>(
      `clinic_catalog_items?${scope({ id: `eq.${input.specialtyId}`, kind: "eq.SPECIALTY", select })}&limit=1`,
      { method: "GET" },
    ),
    store<Array<{ id: string; name: string; attributes: Record<string, unknown> | null }>>(
      `clinic_catalog_items?${scope({ kind: "eq.PROFESSIONAL_SPECIALTY", professional_id: `eq.${input.professionalId}`, specialty_id: `eq.${input.specialtyId}`, select: "id,name,attributes" })}&limit=1`,
      { method: "GET" },
    ),
  ]);
  const prof = profs[0];
  const spec = specs[0];
  if (!prof || !prof.active) throw new StoreError("Profissional não encontrado no catálogo.", 404);
  if (!spec || !spec.active) throw new StoreError("Especialidade não encontrada no catálogo.", 404);

  const wantPadrao = input.padrao === true ? "S" : "N";
  if (existing[0]) {
    const attrs = (existing[0].attributes ?? {}) as Record<string, unknown>;
    if ((attrs.padrao ?? "N") === wantPadrao) {
      return { item: existing[0], created: false as const };
    }
    const updated = await store<Array<{ id: string; kind: string; name: string }>>(
      `clinic_catalog_items?id=eq.${existing[0].id}`,
      { method: "PATCH", body: JSON.stringify({ attributes: { ...attrs, padrao: wantPadrao, updatedBy: input.actorId } }) },
    );
    if (wantPadrao === "S") await unsetOtherDefaults(prof.id, existing[0].id, input.actorId);
    return { item: updated[0] ?? existing[0], created: false as const };
  }

  if (wantPadrao === "S") {
    // Garante unicidade antes do insert.
    await unsetOtherDefaults(prof.id, "", input.actorId);
  }
  const inserted = await store<Array<{ id: string; kind: string; name: string }>>(
    "clinic_catalog_items",
    {
      method: "POST",
      body: JSON.stringify({
        clinic_id: clinicId(),
        kind: "PROFESSIONAL_SPECIALTY",
        source: "WA_AKG",
        source_id: `WAAGK:MS:${prof.source_id}:${spec.source_id}`.slice(0, 120),
        name: `${prof.name} ↔ ${spec.name}`,
        professional_id: prof.id,
        specialty_id: spec.id,
        attributes: { padrao: wantPadrao, createdBy: input.actorId },
        active: true,
      }),
    },
  );
  return { item: inserted[0], created: true as const };
}

// Remove um vínculo médico↔especialidade. Somente o par exato é
// apagado — especialidades e outros vínculos permanecem intactos.
export async function unlinkProfessionalSpecialty(linkId: string): Promise<void> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const deleted = await store<Array<{ id: string }>>(
    `clinic_catalog_items?id=eq.${linkId}&kind=eq.PROFESSIONAL_SPECIALTY`,
    { method: "DELETE" },
  );
  if (!deleted[0]) throw new StoreError("Vínculo não encontrado.", 404);
}

// Edição mínima de especialidade: nome e ativo/inativo. Não afeta
// procedimentos, vínculos ou registros de outras origens.
export async function updateSpecialtyItem(input: {
  id: string;
  name?: string;
  active?: boolean;
}): Promise<void> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name || name.length > 120) throw new StoreError("Nome inválido (até 120 caracteres).", 400);
    body.name = name;
  }
  if (input.active !== undefined) body.active = input.active;
  if (!Object.keys(body).length) return;
  const updated = await store<Array<{ id: string }>>(
    `clinic_catalog_items?id=eq.${input.id}&kind=eq.SPECIALTY`,
    { method: "PATCH", body: JSON.stringify(body) },
  );
  if (!updated[0]) throw new StoreError("Especialidade não encontrada.", 404);
}

// ---------- Administração do catálogo (modalidade, sinônimos, ciclo de vida) ----------
// Edição segura de PROCEDURE/SPECIALTY/PROFESSIONAL: merge server-side
// de attributes — nunca substitui o JSONB inteiro, preservando
// tipo/fixtureOnly/padrao/createdBy e demais chaves administrativas.
// Não altera source/source_id (identidade) nem vínculos.

const ADMIN_EDITABLE_KINDS = new Set(["PROCEDURE", "SPECIALTY", "PROFESSIONAL"]);
const MODALITY_VALUES = new Set(["CONVENIO", "PARTICULAR", "AMBAS"]);

export async function updateCatalogItemAdmin(input: {
  id: string;
  name?: string;
  active?: boolean;
  /** undefined = mantém; null = remove a chave; valor = define */
  modality?: string | null;
  /** Modalidade em consultas (PROFESSIONAL): chave modalidade_consulta. */
  modalityConsulta?: string | null;
  /** Modalidade em exames (PROFESSIONAL): chave modalidade_exame. */
  modalityExame?: string | null;
  /** undefined = mantém; array (possivelmente vazio) = substitui */
  synonyms?: string[] | null;
  actorId: string;
}): Promise<{ id: string; kind: string; name: string }> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const rows = await store<Array<{ id: string; kind: string; name: string; source: string; active: boolean; attributes: Record<string, unknown> | null }>>(
    `clinic_catalog_items?${scope({ id: `eq.${input.id}`, select: "id,kind,name,source,active,attributes" })}&limit=1`,
    { method: "GET" },
  );
  const item = rows[0];
  if (!item) throw new StoreError("Item de catálogo não encontrado.", 404);
  if (!ADMIN_EDITABLE_KINDS.has(item.kind)) {
    throw new StoreError("Este tipo de item não pode ser editado por aqui.", 400);
  }

  const body: Record<string, unknown> = {};
  if (input.name !== undefined) {
    if (item.kind === "PROFESSIONAL") {
      throw new StoreError("O nome do médico vem do cadastro de origem e não pode ser alterado aqui.", 400);
    }
    const name = input.name.trim();
    if (!name || name.length > 120) throw new StoreError("Nome inválido (até 120 caracteres).", 400);
    body.name = name;
  }
  if (input.active !== undefined) body.active = input.active === true;

  const attrs = { ...((item.attributes ?? {}) as Record<string, unknown>) };
  let attrsChanged = false;
  const setModalityKey = (key: string, value: string | null | undefined) => {
    if (value === undefined) return;
    if (value === null || value === "") {
      delete attrs[key];
    } else {
      const m = String(value).toUpperCase();
      if (!MODALITY_VALUES.has(m)) throw new StoreError("Modalidade inválida — use CONVENIO, PARTICULAR ou AMBAS.", 400);
      attrs[key] = m;
    }
    attrsChanged = true;
  };
  if (item.kind === "PROFESSIONAL") {
    setModalityKey("modalidade", input.modality);
    setModalityKey("modalidade_consulta", input.modalityConsulta);
    setModalityKey("modalidade_exame", input.modalityExame);
  } else {
    setModalityKey("modalidade", input.modality);
    if (input.modalityConsulta !== undefined || input.modalityExame !== undefined) {
      throw new StoreError("Modalidade por contexto só se aplica a médicos.", 400);
    }
  }
  if (input.synonyms !== undefined && input.synonyms !== null) {
    if (!Array.isArray(input.synonyms)) throw new StoreError("Sinônimos inválidos.", 400);
    const clean = [...new Set(input.synonyms.map(s => String(s).trim().slice(0, 60)).filter(Boolean))].slice(0, 12);
    if (clean.length) attrs.synonyms = clean;
    else delete attrs.synonyms;
    attrsChanged = true;
  }
  if (attrsChanged) {
    attrs.updatedBy = input.actorId;
    body.attributes = attrs;
  }

  if (!Object.keys(body).length) return { id: item.id, kind: item.kind, name: item.name };
  const updated = await store<Array<{ id: string; kind: string; name: string }>>(
    `clinic_catalog_items?id=eq.${input.id}`,
    { method: "PATCH", body: JSON.stringify(body) },
  );
  if (!updated[0]) throw new StoreError("Item de catálogo não encontrado.", 404);
  return updated[0];
}

// Exclusão com verificação de dependências. Itens WA_AKG são apagados
// fisicamente; itens sincronizados (XCLINIC/XCLINIC_DEMO) recebem
// supressão lógica (active=false + adminSuppressed) porque o sync os
// recriaria — upsertCatalogItem respeita a supressão.
// Nunca apaga histórico: qualquer vínculo em regras, classificações,
// slots, solicitações ou vínculos bloqueia com 409.
export async function deleteCatalogItem(id: string): Promise<{ deleted: boolean; suppressed: boolean }> {
  if (!configured()) throw new StoreError("Base operacional Supabase não configurada.", 503);
  const rows = await store<Array<{ id: string; kind: string; name: string; source: string; attributes: Record<string, unknown> | null }>>(
    `clinic_catalog_items?${scope({ id: `eq.${id}`, select: "id,kind,name,source,attributes" })}&limit=1`,
    { method: "GET" },
  );
  const item = rows[0];
  if (!item) throw new StoreError("Item de catálogo não encontrado.", 404);
  if (!ADMIN_EDITABLE_KINDS.has(item.kind)) {
    throw new StoreError("Este tipo de item não pode ser excluído por aqui.", 400);
  }

  const depChecks: Array<[string, string]> = [
    ["vínculos médico × especialidade", `clinic_catalog_items?${scope({ kind: "eq.PROFESSIONAL_SPECIALTY", select: "id", or: `(professional_id.eq.${id},specialty_id.eq.${id})` })}&limit=1`],
    ["programação semanal", `clinic_schedule_rules?${scope({ select: "id", or: `(professional_id.eq.${id},procedure_id.eq.${id})` })}&limit=1`],
    ["classificações de horário", `clinic_slot_classifications?${scope({ select: "id", procedure_id: `eq.${id}` })}&limit=1`],
    ["horários da agenda", `clinic_slots?${scope({ select: "id", or: `(professional_id.eq.${id},specialty_id.eq.${id})` })}&limit=1`],
    ["histórico de solicitações", `clinic_appointment_requests?${scope({ select: "id", or: `(professional_id.eq.${id},specialty_id.eq.${id})` })}&limit=1`],
  ];
  const used: string[] = [];
  for (const [label, path] of depChecks) {
    const found = await store<Array<{ id: string }>>(path, { method: "GET" }).catch(() => [] as Array<{ id: string }>);
    if (found.length) used.push(label);
  }
  if (used.length) {
    throw new StoreError(
      `"${item.name}" está em uso por: ${used.join(", ")}. Desative o item em vez de excluir — o histórico é preservado.`,
      409,
    );
  }

  if (item.source === "WA_AKG") {
    const deleted = await store<Array<{ id: string }>>(
      `clinic_catalog_items?id=eq.${id}`,
      { method: "DELETE" },
    );
    if (!deleted[0]) throw new StoreError("Item de catálogo não encontrado.", 404);
    return { deleted: true, suppressed: false };
  }

  const attrs = { ...((item.attributes ?? {}) as Record<string, unknown>), adminSuppressed: true };
  await store(`clinic_catalog_items?id=eq.${id}`, {
    method: "PATCH",
    body: JSON.stringify({ active: false, attributes: attrs }),
  });
  return { deleted: false, suppressed: true };
}

// ============================================================
// Agenda unificada — slots reais XCLINIC
//
// O XClinic é a única fonte de disponibilidade (clinic_slots
// source='XCLINIC'). A agenda WA-AKG define a FINALIDADE de cada
// horário por duas camadas:
//   1. programação padrão — clinic_schedule_rules (semanal, com
//      janela, duração, intervalo e validade);
//   2. alteração pontual — clinic_slot_classifications (override
//      por slot, incluindo BLOQUEADO).
// Precedência: override pontual > regra correspondente > sem
// classificação (não ofertável). Slots WA_AKG/XCLINIC_DEMO mantêm
// o comportamento legado (serviço derivado) até a transição.
// ============================================================

export type EffectiveKindInfo = {
  kind: SlotKind | null;
  procedureId: string | null;
  /** override=classificação manual; rule=programação padrão; service=derivada do serviço WA_AKG; none=sem classe */
  source: "override" | "rule" | "service" | "none";
  ruleId?: string;
  durationMinutes: number | null;
  /** Para source='rule': 'start'=início de atendimento; 'covered'=intervalo coberto pela duração de um início anterior (não pode ser ofertado como novo início) */
  ruleRole?: "start" | "covered";
};

const REAL_SLOT_SOURCE = "XCLINIC";
// Fuso da clínica: America/Sao_Paulo sem horário de verão desde 2019 —
// offset fixo UTC-3 (mesmo critério de weekdayInBelem/slotIso).
const TZ_OFFSET_MS = 3 * 3600_000;

function slotLocalParts(startsAt: string): { dateISO: string; weekday: number; minutes: number } {
  const local = new Date(Date.parse(startsAt) - TZ_OFFSET_MS);
  const dateISO = local.toISOString().slice(0, 10);
  const weekday = weekdayInBelem(dateISO);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return { dateISO, weekday, minutes };
}

// Inícios teóricos da regra — MESMA grade do materializador:
// window_start + k*(duration+interval) enquanto start+duration<=window_end.
// interval_minutes é o intervalo ENTRE atendimentos (não duração).
export function ruleCandidateMinutes(rule: ScheduleRule): number[] {
  if (rule.duration_minutes == null) return [];
  const ws = hhmmToMinutes(String(rule.window_start).slice(0, 5));
  const we = hhmmToMinutes(String(rule.window_end).slice(0, 5));
  const step = rule.duration_minutes + (rule.interval_minutes ?? 0);
  if (step <= 0) return [];
  const out: number[] = [];
  for (let s = ws; s + rule.duration_minutes <= we; s += step) out.push(s);
  return out;
}

// Um slot real casa com a regra quando coincide com um início teórico
// da grade da regra, no mesmo profissional, dia da semana e validade.
export function ruleMatchesSlot(rule: ScheduleRule, slot: { source: string; professional_id?: string | null; starts_at: string }): boolean {
  if (!rule.active || rule.duration_minutes == null) return false;
  if (slot.source !== REAL_SLOT_SOURCE) return false;
  if (!slot.professional_id || slot.professional_id !== rule.professional_id) return false;
  const local = slotLocalParts(slot.starts_at);
  if (local.weekday !== rule.weekday) return false;
  if (rule.valid_from && local.dateISO < rule.valid_from) return false;
  if (rule.valid_to && local.dateISO > rule.valid_to) return false;
  return ruleCandidateMinutes(rule).includes(local.minutes);
}

// Classificação efetiva do slot: override pontual > regra (XCLINIC)
// > derivada do serviço (WA_AKG legado). Slots reais sem regra
// aplicável retornam kind=null — nunca são ofertados.
export function effectiveKindForSlot(
  slot: { source: string; service?: string | null; professional_id?: string | null; starts_at: string },
  override: Pick<SlotClassification, "classification" | "procedure_id" | "duration_minutes"> | null | undefined,
  rules: ScheduleRule[],
): EffectiveKindInfo {
  if (override) {
    return {
      kind: override.classification,
      procedureId: override.procedure_id ?? null,
      source: "override",
      durationMinutes: override.duration_minutes ?? null,
    };
  }
  if (slot.source === REAL_SLOT_SOURCE) {
    const match = rules
      .filter(r => ruleMatchesSlot(r, slot))
      .sort((a, b) => String(a.window_start).localeCompare(String(b.window_start)) || a.id.localeCompare(b.id))[0];
    if (match) {
      return {
        kind: match.classification,
        procedureId: match.procedure_id ?? null,
        source: "rule",
        ruleId: match.id,
        durationMinutes: match.duration_minutes ?? null,
      };
    }
    return { kind: null, procedureId: null, source: "none", durationMinutes: null };
  }
  const derived = deriveSlotKind(slot.service);
  return derived
    ? { kind: derived, procedureId: null, source: "service", durationMinutes: null }
    : { kind: null, procedureId: null, source: "none", durationMinutes: null };
}

// ---------- Resolvedor grade-snapped (slots reais XCLINIC) ----------
// Semântica de interval_minutes para a agenda unificada:
//   próximo início elegível = primeiro slot REAL da grade com
//   starts_at >= início_anterior + duration_minutes + interval_minutes.
// Nunca arredonda para horário inexistente — o "próximo" é sempre um
// slot que existe no XClinic. Slots bloqueados/pendentes não ofertam
// (a validação de span cobre a duração; o status é filtrado na oferta).
// A caminhada é determinística por (profissional, data) — idempotente.

export type DaySlotLike = {
  id: string;
  source?: string;
  professional_id?: string | null;
  starts_at: string;
};

// Inícios de UMA regra num conjunto de slots do mesmo profissional e
// mesma data local. Retorna os ids dos slots que são "início válido".
export function ruleStartSlotIdsForDay(
  rule: ScheduleRule,
  daySlots: DaySlotLike[],
): Set<string> {
  const starts = new Set<string>();
  if (!rule.active || rule.duration_minutes == null) return starts;
  const ws = hhmmToMinutes(String(rule.window_start).slice(0, 5));
  const we = hhmmToMinutes(String(rule.window_end).slice(0, 5));
  const dur = rule.duration_minutes;
  const after = dur + (rule.interval_minutes ?? 0);
  const sorted = [...daySlots]
    .filter(s => s.source === REAL_SLOT_SOURCE && s.professional_id === rule.professional_id)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  if (!sorted.length) return starts;
  const dateISO = slotLocalParts(sorted[0].starts_at).dateISO;
  if (rule.valid_from && dateISO < rule.valid_from) return starts;
  if (rule.valid_to && dateISO > rule.valid_to) return starts;
  let cursor = -1;
  for (const s of sorted) {
    const { minutes } = slotLocalParts(s.starts_at);
    if (minutes + dur > we) break; // grade ordenada — nenhum depois cabe
    if (minutes < ws || minutes < cursor) continue;
    starts.add(s.id);
    cursor = minutes + after;
  }
  return starts;
}

export type UnifiedSlotContext = {
  // Classe efetiva de UM slot dentro do lote classificado.
  // Precedência: override pontual > regra (início válido) > serviço
  // (fontes legadas) > nenhum.
  kindFor: (
    slot: DaySlotLike & { service?: string | null },
    override: Pick<SlotClassification, "classification" | "procedure_id" | "duration_minutes"> | null | undefined,
  ) => EffectiveKindInfo;
};

// Constrói o contexto de classificação para um lote de slots.
// `slots` deve conter TODOS os slots do(s) dia(s) relevantes por
// profissional — a caminhada greedy precisa dos irmãos do mesmo dia.
export function createUnifiedSlotContext(rules: ScheduleRule[], slots: DaySlotLike[]): UnifiedSlotContext {
  // slotId → regra vigente. Um slot é "da regra" quando é início
  // válido OU está coberto pela duração de um início (atendimento
  // >30min ocupa os intervalos consecutivos — eles não são inícios,
  // mas pertencem à mesma programação).
  const kindBySlot = new Map<string, ScheduleRule>();
  const coveredBy = new Map<string, ScheduleRule>();
  const groups = new Map<string, DaySlotLike[]>();
  for (const s of slots) {
    if (s.source !== REAL_SLOT_SOURCE || !s.professional_id) continue;
    const dateISO = slotLocalParts(s.starts_at).dateISO;
    const key = `${s.professional_id}|${dateISO}`;
    const arr = groups.get(key) ?? [];
    arr.push(s);
    groups.set(key, arr);
  }
  for (const [key, daySlots] of groups) {
    const [professionalId, dateISO] = key.split("|");
    const weekday = weekdayInBelem(dateISO);
    const sorted = [...daySlots].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const dayRules = rules
      .filter(r => r.active && r.duration_minutes != null
        && r.professional_id === professionalId
        && r.weekday === weekday
        && (!r.valid_from || dateISO >= r.valid_from)
        && (!r.valid_to || dateISO <= r.valid_to))
      .sort((a, b) => String(a.window_start).localeCompare(String(b.window_start)) || a.id.localeCompare(b.id));
    for (const rule of dayRules) {
      const dur = rule.duration_minutes as number;
      // Inícios já cobertos por regra de maior precedência não viram
      // início desta — o tempo já está comprometido.
      const starts = [...ruleStartSlotIdsForDay(rule, sorted)]
        .filter(id => !coveredBy.has(id) && !kindBySlot.has(id));
      for (const slotId of starts) {
        kindBySlot.set(slotId, rule);
        const startMin = slotLocalParts(sorted.find(s => s.id === slotId)!.starts_at).minutes;
        // Cobre os slots seguintes dentro da duração (dur>30min).
        for (const s of sorted) {
          if (s.id === slotId) continue;
          const m = slotLocalParts(s.starts_at).minutes;
          if (m <= startMin || m >= startMin + dur) continue;
          if (kindBySlot.has(s.id) || coveredBy.has(s.id)) continue;
          coveredBy.set(s.id, rule);
        }
      }
    }
  }
  return {
    kindFor(slot, override) {
      if (override) {
        return {
          kind: override.classification,
          procedureId: override.procedure_id ?? null,
          source: "override",
          durationMinutes: override.duration_minutes ?? null,
        };
      }
      if (slot.source === REAL_SLOT_SOURCE) {
        const startRule = kindBySlot.get(slot.id);
        const rule = startRule ?? coveredBy.get(slot.id);
        if (rule) {
          return {
            kind: rule.classification,
            procedureId: rule.procedure_id ?? null,
            source: "rule",
            ruleId: rule.id,
            durationMinutes: rule.duration_minutes ?? null,
            ruleRole: startRule ? "start" : "covered",
          };
        }
        return { kind: null, procedureId: null, source: "none", durationMinutes: null };
      }
      const derived = deriveSlotKind(slot.service);
      return derived
        ? { kind: derived, procedureId: null, source: "service", durationMinutes: null }
        : { kind: null, procedureId: null, source: "none", durationMinutes: null };
    },
  };
}

// ---------- Duração multi-slot ----------
// Slots XCLINIC são atômicos (~30min). Atendimento >30min consome N
// intervalos consecutivos do MESMO profissional no mesmo dia, todos
// AVAILABLE, contíguos e com a mesma classe efetiva — um override
// pontual (ex.: BLOQUEADO) em qualquer intervalo invalida a oferta.

export type SpanSlot = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  status: string;
  professional_id?: string | null;
  source?: string;
  service?: string | null;
};

// Quantidade de slots de 30min necessária para cobrir a duração.
// duration=null → 1 slot (duração do próprio intervalo).
export function slotsNeededForDuration(durationMinutes: number | null | undefined, slotMinutes = 30): number {
  if (durationMinutes == null || durationMinutes <= slotMinutes) return 1;
  return Math.ceil(durationMinutes / slotMinutes);
}

function slotSpanMinutes(slot: SpanSlot): number {
  if (!slot.ends_at) return 30;
  return Math.round((Date.parse(slot.ends_at) - Date.parse(slot.starts_at)) / 60_000) || 30;
}

// Valida que a partir do slot inicial existem N slots consecutivos
// compatíveis. Retorna os ids cobertos ou null quando inválido.
// kindOf resolve a classe efetiva de cada slot (override>regra>serviço).
export function validateConsecutiveSpan(
  start: SpanSlot,
  needed: number,
  daySlots: SpanSlot[],
  kindOf: (s: SpanSlot) => EffectiveKindInfo,
  busyIds: Set<string>,
): string[] | null {
  if (needed <= 1) return busyIds.has(start.id) ? null : [start.id];
  const wanted = kindOf(start);
  if (!wanted.kind || wanted.kind === "BLOQUEADO") return null;
  const byStart = new Map(daySlots.map(s => [Date.parse(s.starts_at), s]));
  const covered: string[] = [start.id];
  let cursor = start;
  for (let i = 1; i < needed; i++) {
    if (busyIds.has(cursor.id)) return null;
    const nextStart = Date.parse(cursor.ends_at ?? new Date(Date.parse(cursor.starts_at) + slotSpanMinutes(cursor) * 60_000).toISOString());
    const next = byStart.get(nextStart);
    if (!next || next.status !== "AVAILABLE" || next.professional_id !== start.professional_id) return null;
    const k = kindOf(next);
    if (!k.kind || k.kind !== wanted.kind || (k.procedureId ?? null) !== (wanted.procedureId ?? null)) return null;
    covered.push(next.id);
    cursor = next;
  }
  if (busyIds.has(cursor.id)) return null;
  return covered;
}

// Classificação pontual em lote — alteração de data/horários
// específicos sem tocar a programação padrão dos demais dias.
export async function classifySlotsBulk(input: {
  slotIds: string[];
  classification: SlotKind;
  procedureId?: string | null;
  durationMinutes?: number | null;
  note?: string | null;
  actorId: string;
}): Promise<{ ok: number; failed: Array<{ slotId: string; error: string }> }> {
  const failed: Array<{ slotId: string; error: string }> = [];
  let ok = 0;
  for (const slotId of [...new Set(input.slotIds)]) {
    try {
      await classifySlot({
        slotId,
        classification: input.classification,
        procedureId: input.procedureId,
        durationMinutes: input.durationMinutes,
        note: input.note,
        actorId: input.actorId,
      });
      ok++;
    } catch (e) {
      failed.push({ slotId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { ok, failed };
}
