import { store, storeConfigured, scope } from "../supabase/store";
import * as agenda from "./agenda-store";
import { catalogModalities, type CatalogModality } from "./agenda-store";
import { effectiveSlotKind, listClassifications, slotOffersKind, type SlotKind } from "./slot-agenda";
import { listRealOfferableSlots, coveredSlotsFor, resolveRealSlotEffective } from "./real-agenda";
import type {
  ConsultationAgendaDeps,
  OfferedSlot,
  PatientCandidate,
  ProfessionalOption,
  SpecialtyOption,
} from "./consultation-flow";

// ============================================================
// consultation-agenda.ts — implementação padrão das deps do
// fluxo de consultas sobre o espelho operacional do Supabase.
// Nenhuma escrita no SQL Server; agenda vem só do Supabase.
//
// Profissionais ofertáveis: SOMENTE médicos do cadastro de origem
// (source_id "MED:{MEDICOID}"). Slots vinculados a registros legados
// PROF:*/WAAGK:* (demo Professionals) nunca são oferecidos.
// ============================================================

const now = () => new Date().toISOString();
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, "pt-BR");

async function professionalNames(): Promise<Map<string, string>> {
  const items = await agenda.listOriginProfessionals();
  return new Map(items.map(i => [i.id, i.name]));
}

// Modalidade administrativa de cada médico (attributes.modalidade_consulta,
// com fallback para modalidade) — a regra de aceitação do fluxo de
// consultas. null = não configurado.
async function professionalModalities(): Promise<Map<string, CatalogModality | null>> {
  const items = await agenda.listOriginProfessionals();
  return new Map(items.map(i => [i.id, catalogModalities(i.attributes).consulta]));
}

// Slots só são ofertáveis quando pertencem a um médico MED:* — slots
// sem profissional ou vinculados a cadastro legado ficam fora da
// disponibilidade (nunca viram "horário real").
async function medSlotFilter<T extends { professional_id?: string | null }>(
  slots: T[],
  medIds?: Set<string>,
): Promise<T[]> {
  const ids = medIds ?? await agenda.originProfessionalIds();
  return slots.filter(s => !!s.professional_id && ids.has(s.professional_id));
}

async function specialtyNames(): Promise<Map<string, string>> {
  const items = await agenda.listCatalog("SPECIALTY");
  return new Map(items.map(i => [i.id, i.name]));
}

// Slots bloqueados na oferta: o slot da solicitação pendente mais os
// intervalos consecutivos cobertos por atendimentos >30min
// (attendance_context.covered_slot_ids) — impede sobreposição.
async function pendingSlotIds(): Promise<Set<string>> {
  try {
    const rows = await agenda.listRequests(undefined, 500);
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

// Filtro da agenda dinâmica: o slot só é ofertável para o tipo pedido
// quando a classificação efetiva (override do atendente ?? derivada do
// serviço) é compatível. BLOQUEADO e classe indeterminada nunca entram.
// Se a tabela de classificações ainda não existir (migração pendente),
// o filtro cai para a classe derivada do serviço — overrides manuais
// simplesmente ainda não existem, então nada é liberado indevidamente.
async function offerableSlots<T extends { id: string; service?: string | null }>(
  slots: T[],
  wanted: SlotKind,
): Promise<T[]> {
  if (!slots.length) return slots;
  const overrides = await listClassifications(slots.map(s => s.id)).catch(() => new Map<string, { classification: SlotKind }>());
  return slots.filter(s => slotOffersKind(effectiveSlotKind(s, overrides.get(s.id) ?? null), wanted));
}

export function defaultConsultationDeps(): ConsultationAgendaDeps | null {
  if (!storeConfigured()) return null;

  return {
    // Especialidades com pelo menos um horário futuro disponível —
    // união entre a agenda legada (WA_AKG/demo) e os slots reais
    // XCLINIC classificados como CONSULTA.
    async listSpecialties(): Promise<SpecialtyOption[]> {
      const [slots, real] = await Promise.all([
        agenda.listMirrorSlots({ from: now(), status: "AVAILABLE", limit: 500 }),
        listRealOfferableSlots({ wanted: "CONSULTA", limit: 500 }).catch(() => []),
      ]);
      const consultable = await offerableSlots(await medSlotFilter(slots), "CONSULTA");
      const ids = new Set(consultable.map(s => s.specialty_id).filter((x): x is string => !!x));
      // Especialidades ofertadas = resolvida do slot + todos os vínculos
      // médico × especialidade — o paciente pode escolher qualquer
      // especialidade que o médico atenda, não só a padrão do cadastro.
      for (const r of real) for (const sid of r.specialtyIds) ids.add(sid);
      if (!ids.size) return [];
      const names = await specialtyNames();
      return [...ids]
        .map(id => ({ id, name: names.get(id) ?? "Especialidade" }))
        .sort(byName);
    },

    // Profissionais que realmente têm vaga futura na especialidade —
    // união agenda legada + slots reais XCLINIC classificados.
    async listProfessionals(specialtyId: string): Promise<ProfessionalOption[]> {
      const [slots, real] = await Promise.all([
        agenda.listMirrorSlots({ specialtyId, from: now(), status: "AVAILABLE", limit: 500 }),
        listRealOfferableSlots({ wanted: "CONSULTA", specialtyId, limit: 500 }).catch(() => []),
      ]);
      const consultable = await offerableSlots(await medSlotFilter(slots), "CONSULTA");
      const ids = new Set(consultable.map(s => s.professional_id).filter((x): x is string => !!x));
      for (const r of real) if (r.slot.professional_id) ids.add(r.slot.professional_id);
      if (!ids.size) return [];
      const [names, modalities] = await Promise.all([professionalNames(), professionalModalities()]);
      return [...ids]
        .map(id => ({ id, name: names.get(id) ?? "Profissional", modality: modalities.get(id) ?? null }))
        .sort(byName);
    },

    // Horários futuros AVAILABLE — união da agenda legada e dos slots
    // reais XCLINIC classificados, excluindo vagas com solicitação
    // local pendente (inclui intervalos cobertos por duração>30min).
    async listSlots(input): Promise<OfferedSlot[]> {
      const [slots, busy, names, real] = await Promise.all([
        agenda.listMirrorSlots({
          specialtyId: input.specialtyId,
          from: now(),
          status: "AVAILABLE",
          limit: 300,
        }),
        pendingSlotIds(),
        professionalNames(),
        listRealOfferableSlots({
          wanted: "CONSULTA",
          specialtyId: input.specialtyId,
          professionalId: input.professionalId ?? undefined,
          limit: input.limit ?? 60,
        }).catch(() => []),
      ]);
      const consultable = await offerableSlots(await medSlotFilter(slots), "CONSULTA");
      const legacy = consultable
        .filter(s => !busy.has(s.id))
        .filter(s => !input.professionalId || s.professional_id === input.professionalId)
        .map(s => ({
          id: s.id,
          startsAt: s.starts_at,
          professionalName: s.professional_id ? names.get(s.professional_id) ?? null : null,
          professionalId: s.professional_id ?? null,
        }));
      const realSlots = real
        .filter(r => !busy.has(r.slot.id))
        .map(r => ({
          id: r.slot.id,
          startsAt: r.slot.starts_at,
          professionalName: r.slot.professional_id ? names.get(r.slot.professional_id) ?? null : null,
          professionalId: r.slot.professional_id ?? null,
        }));
      return [...legacy, ...realSlots]
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .slice(0, input.limit ?? 60);
    },

    // Todos os pacientes do tenant com o telefone — telefone não é identidade única
    async findPatientsByPhone(phoneDigits: string): Promise<PatientCandidate[]> {
      if (!phoneDigits) return [];
      const rows = await store<Array<{ id: string; full_name: string; document: string | null; birth_date: string | null; source: string }>>(
        `clinic_patients?${scope({ phone_digits: `eq.${phoneDigits}`, select: "id,full_name,document,birth_date,source", "metadata->>merged_into": "is.null" })}&limit=10`,
        { method: "GET" },
      );
      return rows.map(r => ({ id: r.id, fullName: r.full_name, document: r.document, birthDate: r.birth_date, source: r.source }));
    },

    // Pacientes por CPF em qualquer fonte — o match por documento é
    // forte e prefere a identidade oficial XCLINIC quando existe.
    async findPatientsByDocument(document: string): Promise<PatientCandidate[]> {
      const digits = document.replace(/\D/g, "");
      if (digits.length !== 11) return [];
      const rows = await store<Array<{ id: string; full_name: string; document: string | null; birth_date: string | null; source: string }>>(
        `clinic_patients?${scope({ document: `eq.${digits}`, select: "id,full_name,document,birth_date,source", "metadata->>merged_into": "is.null" })}&limit=10`,
        { method: "GET" },
      );
      return rows
        .map(r => ({ id: r.id, fullName: r.full_name, document: r.document, birthDate: r.birth_date, source: r.source }))
        .sort((a, b) => (a.source === "XCLINIC" ? -1 : 0) - (b.source === "XCLINIC" ? -1 : 0));
    },

    // Enriquecimento in-place do documento WA_AKG — o upsert criaria
    // duplicata porque a identidade canônica inclui o CPF.
    async updatePatientDocument(patientId: string, document: string) {
      const digits = document.replace(/\D/g, "");
      if (!patientId || digits.length !== 11) return;
      await store(`clinic_patients?${scope({ id: `eq.${patientId}`, source: "eq.WA_AKG" })}`, {
        method: "PATCH",
        body: JSON.stringify({ document: digits }),
      });
    },

    // Novo paciente sempre como WA_AKG — nunca escreve em fonte oficial
    async upsertPatient(input) {
      const phone = input.phone?.replace(/\D/g, "") || undefined;
      const res = await agenda.upsertPatient({
        source: "WA_AKG",
        fullName: input.fullName,
        phone,
        document: input.document,
        birthDate: input.birthDate,
        // Com CPF/nascimento informados o paciente é CANDIDATE (aguardando
        // conferência); sem eles permanece UNVERIFIED e nunca confirma
        // automaticamente por telefone.
        identificationState: input.document || input.birthDate ? "CANDIDATE" : "UNVERIFIED",
      });
      return { id: res.id };
    },

    // Convênios aceitos — catálogo CONVENIO oficial sincronizado do XClinic.
    listConvenios: async () => {
      const items = await agenda.listCatalog("CONVENIO");
      return items.map(i => ({ id: i.id, name: i.name }));
    },

    requestAppointment: async input => {
      // Slot real XCLINIC com duração>30min cobre intervalos
      // consecutivos — registra os ids para bloquear vizinhos na oferta.
      const ctx: Record<string, unknown> = { ...(input.attendanceContext ?? {}) };
      try {
        const resolved = await resolveRealSlotEffective(input.slotId);
        if (resolved) {
          const covered = await coveredSlotsFor(resolved.slot, resolved.effective.durationMinutes);
          if (covered.length > 1) ctx.covered_slot_ids = covered;
        }
      } catch {
        // best-effort: a solicitação não deve falhar por isso
      }
      return agenda.requestAppointment({
        patientId: input.patientId,
        slotId: input.slotId,
        modality: input.modality,
        consultationType: input.consultationType as "PRIMEIRA" | "RETORNO" | undefined,
        specialtyId: input.specialtyId,
        professionalId: input.professionalId,
        idempotencyKey: input.idempotencyKey,
        attendanceContext: ctx,
      });
    },

    recordResult: input => agenda.recordAttendanceResult({
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      requestId: input.requestId,
      patientId: input.patientId,
      menuOption: input.menuOption,
      modality: input.modality,
      consultationType: input.consultationType,
      specialtyId: input.specialtyId,
      professionalId: input.professionalId,
      requestedSlotId: input.requestedSlotId,
      result: input.result,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload,
    }),
  };
}

// ---------- Disponibilidade para o módulo de identificação ----------
// Substitui a consulta ao SQL Server demo (query.ps1 availability),
// que dependia das tabelas fictícias Professionals/Slots. A resposta
// usa a mesma agenda operacional do Supabase: somente médicos MED:*,
// slots AVAILABLE futuros, classe efetiva definida e nunca BLOQUEADO.
// paymentModes fica vazio — não existe fonte de modalidades no
// espelho; pedidos por convênio simplesmente não encontram vagas.

export function identificationAvailability() {
  return async () => {
    const empty = { professionals: [] as Array<{ name: string; specialty: string }>, slots: [] as Array<{ professional: string; specialty?: string; service: string; startsAt: string; status: string }>, paymentModes: [] as Array<{ professional: string; paymentMode: "PARTICULAR" | "CONVENIO"; payorName: string | null; fixtureOnly: boolean }> };
    if (!storeConfigured()) return empty;
    try {
      const [profs, rawSlots, links, specialties] = await Promise.all([
        agenda.listOriginProfessionals(),
        agenda.listMirrorSlots({ from: now(), status: "AVAILABLE", limit: 500 }),
        agenda.listCatalog("PROFESSIONAL_SPECIALTY").catch(() => []),
        agenda.listCatalog("SPECIALTY").catch(() => []),
      ]);
      const specName = new Map(specialties.map(s => [s.id, s.name]));
      const profSpec = new Map<string, string>();
      for (const l of links) {
        if (!l.professional_id || !l.specialty_id) continue;
        const isPadrao = (l.attributes as { padrao?: string } | undefined)?.padrao === "S";
        if (isPadrao || !profSpec.has(l.professional_id)) profSpec.set(l.professional_id, specName.get(l.specialty_id) ?? "");
      }
      const medIds = new Set(profs.map(p => p.id));
      const profName = new Map(profs.map(p => [p.id, p.name]));
      const slots = (await medSlotFilter(rawSlots, medIds))
        .filter(s => !!s.professional_id && profName.has(s.professional_id));
      const busy = await pendingSlotIds();
      const cls = slots.length
        ? await listClassifications(slots.map(s => s.id)).catch(() => new Map<string, { classification: SlotKind }>())
        : new Map<string, { classification: SlotKind }>();
      const offerable = slots.filter(s => {
        if (busy.has(s.id)) return false;
        const kind = effectiveSlotKind(s, cls.get(s.id) ?? null);
        return !!kind && kind !== "BLOQUEADO";
      });
      // Slots reais XCLINIC classificados pela agenda unificada.
      const real = await listRealOfferableSlots({ wanted: "CONSULTA", limit: 500 }).catch(() => []);
      const realSlots = real
        .filter(r => !busy.has(r.slot.id))
        .map(r => ({
          professional: r.slot.professional_id ? profName.get(r.slot.professional_id) ?? "" : "",
          specialty: r.specialtyId ? specName.get(r.specialtyId) : undefined,
          service: "Consulta",
          startsAt: r.slot.starts_at,
          status: "AVAILABLE",
        }));
      return {
        professionals: profs.map(p => ({ name: p.name, specialty: profSpec.get(p.id) ?? "" })),
        slots: [
          ...offerable.map(s => ({
            professional: profName.get(s.professional_id as string) ?? "",
            specialty: s.specialty_id ? specName.get(s.specialty_id) : undefined,
            service: s.service ?? "",
            startsAt: s.starts_at,
            status: "AVAILABLE",
          })),
          ...realSlots,
        ],
        paymentModes: [],
      };
    } catch {
      return empty;
    }
  };
}
