import { store, storeConfigured, scope, StoreError } from "../supabase/store";
import {
  listSlotsBySource,
  listRequests,
  originProfessionalIds,
  type ClinicSlot,
  type ClinicCatalogItem,
} from "./agenda-store";
import {
  createUnifiedSlotContext,
  listClassifications,
  listScheduleRules,
  slotsNeededForDuration,
  validateConsecutiveSpan,
  type EffectiveKindInfo,
  type ScheduleRule,
  type SlotClassification,
  type SlotKind,
  type SpanSlot,
} from "./slot-agenda";
import { slotOffersKind } from "./slot-agenda";

// ============================================================
// real-agenda.ts — oferta da agenda unificada
//
// Disponibilidade real = slots XCLINIC AVAILABLE ∩ programação
// da agenda WA-AKG (override pontual > regra padrão) ∩ duração
// validada ∩ sem solicitação pendente.
//
// Slots WA_AKG/XCLINIC_DEMO seguem o fluxo legado nos módulos de
// consulta/exame — esta camada só resolve a origem real.
// ============================================================

const REAL_SOURCE = "XCLINIC";
const OFFER_HORIZON_DAYS = 92;
const PAGE = 1000;

export type RealOfferableSlot = {
  slot: ClinicSlot;
  effective: EffectiveKindInfo;
  /** especialidade resolvida: procedimento da regra ou vínculo padrão do profissional */
  specialtyId: string | null;
  /** todas as especialidades ofertáveis: resolvida + vínculos do profissional */
  specialtyIds: string[];
  /** ids de todos os slots de 30min consumidos pelo atendimento (duração>30) */
  coveredSlotIds: string[];
};

function addDaysISO(dateISO: string, days: number): string {
  const d = new Date(`${dateISO}T12:00:00-03:00`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function fetchRealSlots(input: { from: string; to: string; professionalId?: string }): Promise<ClinicSlot[]> {
  const out: ClinicSlot[] = [];
  for (let offset = 0; offset < 10000; offset += PAGE) {
    const page = await listSlotsBySource({
      source: REAL_SOURCE,
      status: "AVAILABLE",
      from: input.from,
      to: input.to,
      professionalId: input.professionalId,
      limit: PAGE,
      offset,
    });
    out.push(...page);
    if (page.length < PAGE) break;
  }
  return out;
}

// Especialidade efetiva do slot real: regra→procedimento→especialidade;
// sem procedimento, vínculo padrão PROFESSIONAL_SPECIALTY do médico.
// Exportada para a Agenda do dia (mirror) aplicar a mesma precedência.
export function buildSpecialtyResolver(
  rules: ScheduleRule[],
  catalog: ClinicCatalogItem[],
): (slot: ClinicSlot, effective: EffectiveKindInfo) => string | null {
  const specByProcedure = new Map(
    catalog.filter(c => c.kind === "PROCEDURE" && c.specialty_id).map(c => [c.id, c.specialty_id as string]),
  );
  const specByProfessional = new Map<string, string>();
  for (const link of catalog.filter(c => c.kind === "PROFESSIONAL_SPECIALTY" && c.professional_id && c.specialty_id)) {
    const pid = link.professional_id as string;
    const sid = link.specialty_id as string;
    const isPadrao = (link.attributes as { padrao?: string } | null)?.padrao === "S";
    if (isPadrao || !specByProfessional.has(pid)) specByProfessional.set(pid, sid);
  }
  const ruleById = new Map(rules.map(r => [r.id, r]));
  return (slot, effective) => {
    if (effective.source === "rule" && effective.ruleId) {
      const rule = ruleById.get(effective.ruleId);
      if (rule?.procedure_id) return specByProcedure.get(rule.procedure_id) ?? null;
    }
    if (slot.professional_id) return specByProfessional.get(slot.professional_id) ?? null;
    return null;
  };
}

// Slots cobertos por solicitações pendentes: o slot da solicitação
// mais os intervalos consecutivos registrados em
// attendance_context.covered_slot_ids (atendimentos >30min).
async function pendingCoverage(): Promise<Set<string>> {
  try {
    const rows = await listRequests(undefined, 500);
    const busy = new Set<string>();
    for (const r of rows) {
      if (!["PENDING", "PENDING_SYNC"].includes(r.status)) continue;
      if (r.slot_id) busy.add(r.slot_id);
      const ctx = r.attendance_context as { covered_slot_ids?: unknown } | null;
      const covered = ctx?.covered_slot_ids;
      if (Array.isArray(covered)) for (const id of covered) if (typeof id === "string") busy.add(id);
    }
    return busy;
  } catch {
    return new Set();
  }
}

// Slots reais ofertáveis para um tipo de atendimento. Retorna apenas
// inícios de atendimento válidos — duração>30min já validada contra
// os intervalos consecutivos (validateConsecutiveSpan).
export async function listRealOfferableSlots(input: {
  wanted: SlotKind;
  procedureId?: string | null;
  professionalId?: string;
  specialtyId?: string;
  from?: string;
  limit?: number;
}): Promise<RealOfferableSlot[]> {
  if (!storeConfigured()) return [];
  const from = input.from ?? new Date().toISOString();
  const to = `${addDaysISO(from.slice(0, 10), OFFER_HORIZON_DAYS)}T23:59:59-03:00`;
  const [rules, rawSlots, catalog] = await Promise.all([
    listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]),
    fetchRealSlots({ from, to, professionalId: input.professionalId }),
    store<ClinicCatalogItem[]>(
      `clinic_catalog_items?${scope({ select: "id,kind,name,source_id,professional_id,specialty_id,attributes,active", active: "eq.true" })}`,
      { method: "GET" },
    ).catch(() => [] as ClinicCatalogItem[]),
  ]);
  if (!rawSlots.length) return [];

  const overrides = await listClassifications(rawSlots.map(s => s.id)).catch(() => new Map<string, SlotClassification>());
  const busy = await pendingCoverage();
  const resolveSpecialty = buildSpecialtyResolver(rules, catalog);
  // Vínculos médico × especialidade: a consulta oferta TODAS as
  // especialidades vinculadas ao profissional, não apenas a padrão —
  // o filtro por specialtyId casa por vínculo quando a resolvida difere.
  const specsByProfessional = new Map<string, Set<string>>();
  for (const link of catalog) {
    if (link.kind !== "PROFESSIONAL_SPECIALTY" || !link.professional_id || !link.specialty_id) continue;
    const pid = link.professional_id as string;
    const set = specsByProfessional.get(pid) ?? new Set<string>();
    set.add(link.specialty_id as string);
    specsByProfessional.set(pid, set);
  }
  const medIds = await originProfessionalIds().catch(() => new Set<string>());

  // Índice por (profissional, data local) para a validação de span.
  const dayIndex = new Map<string, SpanSlot[]>();
  const localDateOf = (iso: string) => {
    const d = new Date(Date.parse(iso) - 3 * 3600_000);
    return d.toISOString().slice(0, 10);
  };
  for (const s of rawSlots) {
    const key = `${s.professional_id ?? ""}|${localDateOf(s.starts_at)}`;
    const arr = dayIndex.get(key) ?? [];
    arr.push(s as SpanSlot);
    dayIndex.set(key, arr);
  }
  for (const arr of dayIndex.values()) arr.sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  const ctx = createUnifiedSlotContext(rules, rawSlots);
  const kindOf = (s: SpanSlot): EffectiveKindInfo =>
    ctx.kindFor(
      { id: s.id, source: s.source ?? REAL_SOURCE, service: s.service, professional_id: s.professional_id, starts_at: s.starts_at },
      overrides.get(s.id) ?? null,
    );

  const out: RealOfferableSlot[] = [];
  for (const slot of rawSlots) {
    // médico precisa ser origem MED:* ativa — slots órfãos nunca ofertam
    if (!slot.professional_id || !medIds.has(slot.professional_id)) continue;
    if (busy.has(slot.id)) continue;
    const effective = kindOf(slot as SpanSlot);
    if (!slotOffersKind(effective.kind, input.wanted)) continue;
    // Slot coberto pela duração de um início anterior não pode ser
    // ofertado como novo início — evita sobreposição de atendimentos.
    // Override pontual (source='override') é exceção e segue normal.
    if (effective.source === "rule" && effective.ruleRole === "covered") continue;
    // Exame/procedimento exige identificação: procedureId informado
    // deve casar exatamente; sem filtro, qualquer procedimento vale
    // (usado pelo catálogo de exames).
    if ((input.wanted === "EXAME" || input.wanted === "PROCEDIMENTO") && effective.procedureId) {
      if (input.procedureId && effective.procedureId !== input.procedureId) continue;
    } else if (input.wanted === "EXAME" || input.wanted === "PROCEDIMENTO") {
      continue; // EXAME/PROCEDIMENTO sem procedure_id nunca é ofertado
    }
    const specialtyId = resolveSpecialty(slot, effective);
    const linkedSpecs = (slot.professional_id && specsByProfessional.get(slot.professional_id)) || new Set<string>();
    if (input.specialtyId && specialtyId !== input.specialtyId && !linkedSpecs.has(input.specialtyId)) continue;
    // Duração: todos os intervalos consecutivos precisam estar
    // disponíveis, contíguos e com a mesma classe efetiva.
    const needed = slotsNeededForDuration(effective.durationMinutes);
    const daySlots = dayIndex.get(`${slot.professional_id}|${localDateOf(slot.starts_at)}`) ?? [];
    const covered = validateConsecutiveSpan(slot as SpanSlot, needed, daySlots, kindOf, busy);
    if (!covered) continue;
    const specialtyIds = [...new Set([specialtyId, ...linkedSpecs].filter((x): x is string => !!x))];
    out.push({ slot, effective, specialtyId, specialtyIds, coveredSlotIds: covered });
    if (out.length >= (input.limit ?? 200)) break;
  }
  return out.sort((a, b) => a.slot.starts_at.localeCompare(b.slot.starts_at));
}

// Intervalos consecutivos cobertos por um slot-início — usado no
// registro da solicitação para bloquear os slots vizinhos na oferta.
export async function coveredSlotsFor(slot: ClinicSlot, durationMinutes: number | null): Promise<string[]> {
  if (!storeConfigured()) return [slot.id];
  const needed = slotsNeededForDuration(durationMinutes);
  if (needed <= 1) return [slot.id];
  const dateISO = new Date(Date.parse(slot.starts_at) - 3 * 3600_000).toISOString().slice(0, 10);
  const from = `${dateISO}T00:00:00-03:00`;
  const to = `${dateISO}T23:59:59-03:00`;
  const daySlots = await listSlotsBySource({
    source: REAL_SOURCE,
    status: "AVAILABLE",
    from,
    to,
    professionalId: slot.professional_id ?? undefined,
    limit: 200,
  });
  const rules = await listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]);
  const overrides = await listClassifications(daySlots.map(s => s.id)).catch(() => new Map<string, SlotClassification>());
  const ctx = createUnifiedSlotContext(rules, daySlots as SpanSlot[]);
  const kindOf = (s: SpanSlot): EffectiveKindInfo =>
    ctx.kindFor(
      { id: s.id, source: s.source ?? REAL_SOURCE, service: s.service, professional_id: s.professional_id, starts_at: s.starts_at },
      overrides.get(s.id) ?? null,
    );
  return validateConsecutiveSpan(slot as SpanSlot, needed, daySlots as SpanSlot[], kindOf, new Set()) ?? [slot.id];
}

export { StoreError };

// Resolve a classe efetiva de UM slot real — usado no registro da
// solicitação para calcular os intervalos consecutivos cobertos.
export async function resolveRealSlotEffective(slotId: string): Promise<{ slot: ClinicSlot; effective: EffectiveKindInfo } | null> {
  if (!storeConfigured()) return null;
  const rows = await store<ClinicSlot[]>(
    "clinic_slots?" + scope({
      select: "id,clinic_id,source,source_slot_key,service,starts_at,ends_at,status,professional_id,specialty_id,is_local_request,source_synced_at",
      id: "eq." + slotId,
    }),
    { method: "GET" },
  );
  const slot = rows[0];
  if (!slot || slot.source !== REAL_SOURCE) return null;
  // O resolvedor greedy precisa dos irmãos do mesmo dia — busca a
  // grade completa do médico na data do slot.
  const dateISO = new Date(Date.parse(slot.starts_at) - 3 * 3600_000).toISOString().slice(0, 10);
  const [rules, daySlots, overrides] = await Promise.all([
    listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]),
    listSlotsBySource({
      source: REAL_SOURCE,
      status: "AVAILABLE",
      from: `${dateISO}T00:00:00-03:00`,
      to: `${dateISO}T23:59:59.999-03:00`,
      professionalId: slot.professional_id ?? undefined,
      limit: 200,
    }).catch(() => [slot] as ClinicSlot[]),
    listClassifications([slot.id]).catch(() => new Map<string, SlotClassification>()),
  ]);
  const ctx = createUnifiedSlotContext(rules, daySlots);
  return {
    slot,
    effective: ctx.kindFor(slot, overrides.get(slot.id) ?? null),
  };
}
