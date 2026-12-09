import { store, rpc, storeConfigured, clinicId, scope } from "../supabase/store";

// ============================================================
// agenda-store.ts — repositório da base operacional Supabase
// Espelho da agenda + pacientes + solicitações + resultados.
// XClinic/SQL Server é a fonte oficial (somente leitura).
// ============================================================

export type ClinicPatient = {
  id: string;
  clinic_id: string;
  source: "XCLINIC" | "XCLINIC_DEMO" | "WA_AKG";
  source_patient_id: string | null;
  full_name: string;
  phone: string | null;
  phone_digits?: string | null;
  wa_identity_key?: string | null;
  document: string | null;
  birth_date: string | null;
  identification_state: "UNVERIFIED" | "CANDIDATE" | "CONFIRMED" | "MANUAL";
};

export type CatalogKind =
  | "SPECIALTY" | "PROFESSIONAL" | "PROFESSIONAL_SPECIALTY"
  | "CONVENIO" | "CONVENIO_PLAN" | "PROCEDURE";

export type ClinicCatalogItem = {
  id: string;
  clinic_id: string;
  kind: CatalogKind;
  source: string;
  source_id: string;
  code: string | null;
  name: string;
  professional_id: string | null;
  specialty_id: string | null;
  convenio_id: string | null;
  attributes: Record<string, unknown>;
  active: boolean;
};

export type ClinicSlot = {
  id: string;
  clinic_id: string;
  source: string;
  source_slot_key: string;
  service: string | null;
  starts_at: string;
  ends_at: string | null;
  status: "AVAILABLE" | "BOOKED" | "BLOCKED" | "CANCELLED" | "PAST";
  professional_id: string | null;
  specialty_id: string | null;
  is_local_request: boolean;
  source_synced_at: string | null;
  attributes?: Record<string, unknown> | null;
};

export type AppointmentRequestStatus =
  | "PENDING" | "PENDING_SYNC" | "CONFIRMED" | "CANCELLED" | "REJECTED";

export type ClinicAppointmentRequest = {
  id: string;
  clinic_id: string;
  patient_id: string;
  slot_id: string | null;
  modality: "CONVENIO" | "PARTICULAR";
  consultation_type: "PRIMEIRA" | "RETORNO" | null;
  specialty_id: string | null;
  professional_id: string | null;
  status: AppointmentRequestStatus;
  idempotency_key: string;
  source: string;
  attendance_context?: Record<string, unknown> | null;
  conflict_note: string | null;
};

function configured() {
  return storeConfigured();
}

// ---------- Pacientes ----------

export async function upsertPatient(input: {
  source: "XCLINIC" | "XCLINIC_DEMO" | "WA_AKG";
  sourcePatientId?: string;
  fullName: string;
  phone?: string;
  document?: string;
  birthDate?: string;
  identificationState?: ClinicPatient["identification_state"];
  metadata?: Record<string, unknown>;
}): Promise<{ id: string; identification_state: string; source: string }> {
  return rpc("clinic_upsert_patient", {
    p_clinic: clinicId(),
    p_source: input.source,
    p_source_patient_id: input.sourcePatientId ?? null,
    p_full_name: input.fullName,
    p_phone: input.phone ?? null,
    p_document: input.document ?? null,
    p_birth_date: input.birthDate ?? null,
    p_identification_state: input.identificationState ?? "UNVERIFIED",
    p_metadata: input.metadata ?? {},
  });
}

export async function findPatientByDocument(document: string): Promise<ClinicPatient | null> {
  const rows = await store<ClinicPatient[]>(
    `clinic_patients?${scope({ document: `eq.${document}`, select: "*" })}&limit=1`,
    { method: "GET" },
  );
  return rows[0] ?? null;
}

export async function findPatientByPhone(phone: string): Promise<ClinicPatient | null> {
  const digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  const rows = await store<ClinicPatient[]>(
    `clinic_patients?${scope({ phone_digits: `eq.${digits}`, select: "*" })}&limit=1`,
    { method: "GET" },
  );
  return rows[0] ?? null;
}

export async function listPatients(input: { q?: string; limit?: number } = {}): Promise<ClinicPatient[]> {
  const filters = [scope({ select: "*", order: "created_at.desc" })];
  const q = input.q?.trim();
  if (q) {
    const like = `*${q.replace(/[%_*,()]/g, "")}*`;
    filters.push(`or=(full_name.ilike.${like},phone.ilike.${like},document.ilike.${like},source_patient_id.ilike.${like})`);
  }
  filters.push(`limit=${Math.min(Math.max(input.limit ?? 100, 1), 500)}`);
  return store<ClinicPatient[]>(`clinic_patients?${filters.join("&")}`, { method: "GET" });
}

// ---------- Catálogo ----------

// Identidade canônica do médico: source_id "MED:{MEDICOID}" — proveniente
// do cadastro MEDICOS do XClinic (demo ou oficial). Registros legados
// "PROF:*" (tabela Professionals do demo) e "WAAGK:*" nunca são
// identidade oficial de profissional e não podem ser oferecidos.
export function isOriginProfessional(item: { source_id?: string | null }): boolean {
  return typeof item.source_id === "string" && item.source_id.startsWith("MED:");
}

// ---------- Modalidade administrativa (attributes JSONB) ----------
// Configuração da recepção por item do catálogo — sem migration.
//   attributes.modalidade: "CONVENIO" | "PARTICULAR" | "AMBAS"
//   attributes.synonyms:   string[] (formas alternativas do nome)
// Ausente = não configurado → o fluxo encaminha para atendimento humano
// (nunca presume convênio nem particular).
export type CatalogModality = "CONVENIO" | "PARTICULAR" | "AMBAS";
export const CATALOG_MODALITIES: readonly CatalogModality[] = ["CONVENIO", "PARTICULAR", "AMBAS"];

export function catalogModality(attributes: unknown): CatalogModality | null {
  const v = (attributes as Record<string, unknown> | null | undefined)?.modalidade;
  return typeof v === "string" && (CATALOG_MODALITIES as readonly string[]).includes(v)
    ? (v as CatalogModality)
    : null;
}

// Modalidade por contexto do profissional: um médico pode atender
// consulta só particular e exame por convênio (e vice-versa). As
// chaves específicas modalidade_consulta/modalidade_exame têm
// precedência; na ausência, cai para o campo legado `modalidade`.
export function catalogModalities(attributes: unknown): { consulta: CatalogModality | null; exame: CatalogModality | null } {
  const attrs = (attributes ?? {}) as Record<string, unknown>;
  const read = (key: string): CatalogModality | null => {
    const v = attrs[key];
    return typeof v === "string" && (CATALOG_MODALITIES as readonly string[]).includes(v)
      ? (v as CatalogModality)
      : null;
  };
  const legacy = catalogModality(attributes);
  return { consulta: read("modalidade_consulta") ?? legacy, exame: read("modalidade_exame") ?? legacy };
}

export function catalogSynonyms(attributes: unknown): string[] {
  const v = (attributes as Record<string, unknown> | null | undefined)?.synonyms;
  if (!Array.isArray(v)) return [];
  return v.filter((s): s is string => typeof s === "string" && s.trim().length > 0).map(s => s.trim());
}

// Exclusão lógica de itens sincronizados: o sync recriaria o registro
// se ele fosse apagado, então a supressão fica em attributes e o
// upsertCatalogItem a respeita (mantém active=false).
export const ADMIN_SUPPRESSED_KEY = "adminSuppressed";

export async function listCatalog(kind?: CatalogKind, specialtyId?: string, opts?: { includeInactive?: boolean }): Promise<ClinicCatalogItem[]> {
  const filters = [scope({ select: "*", order: "name.asc" })];
  if (!opts?.includeInactive) filters[0] += "&active=eq.true";
  if (kind) filters.push(`kind=eq.${kind}`);
  if (specialtyId) filters.push(`specialty_id=eq.${specialtyId}`);
  // PostgREST limita a 1000 linhas por resposta — sem paginação o
  // catálogo administrativo (all=1, ~3,4k profissionais) truncava
  // silenciosamente e escondia itens do fim do alfabeto.
  const base = `clinic_catalog_items?${filters.join("&")}`;
  const out: ClinicCatalogItem[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await store<ClinicCatalogItem[]>(`${base}&limit=1000&offset=${offset}`, { method: "GET" });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

// Profissionais canônicos (médicos MED:*) com seus UUIDs de catálogo.
export async function listOriginProfessionals(): Promise<ClinicCatalogItem[]> {
  return (await listCatalog("PROFESSIONAL")).filter(isOriginProfessional);
}

export async function originProfessionalIds(): Promise<Set<string>> {
  return new Set((await listOriginProfessionals()).map(i => i.id));
}

export async function upsertCatalogItem(input: {
  kind: CatalogKind;
  source: string;
  sourceId: string;
  code?: string;
  name: string;
  professionalId?: string;
  specialtyId?: string;
  convenioId?: string;
  attributes?: Record<string, unknown>;
  active?: boolean;
  sourceSyncedAt?: string;
}): Promise<ClinicCatalogItem> {
  // Merge de attributes: o sync é dono das chaves que ele envia
  // (tipo, fixtureOnly, padrao...), mas NÃO pode apagar a configuração
  // administrativa da recepção (modalidade, synonyms, adminSuppressed).
  // Sem isso, cada sincronização sobrescreveria o JSONB inteiro.
  const existing = await store<ClinicCatalogItem[]>(
    `clinic_catalog_items?${scope({
      kind: `eq.${input.kind}`,
      source: `eq.${input.source}`,
      source_id: `eq.${input.sourceId}`,
      select: "id,attributes,active",
    })}&limit=1`,
    { method: "GET" },
  ).catch(() => [] as ClinicCatalogItem[]);
  const prevAttrs = (existing[0]?.attributes ?? {}) as Record<string, unknown>;
  const mergedAttrs = { ...prevAttrs, ...(input.attributes ?? {}) };
  // Supressão administrativa (exclusão lógica de item sincronizado):
  // o sync nunca reativa um item suprimido pela recepção.
  const suppressed = prevAttrs[ADMIN_SUPPRESSED_KEY] === true;
  const rows = await store<ClinicCatalogItem[]>("clinic_catalog_items?on_conflict=clinic_id,kind,source,source_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({
      clinic_id: clinicId(),
      kind: input.kind,
      source: input.source,
      source_id: input.sourceId,
      code: input.code ?? null,
      name: input.name,
      professional_id: input.professionalId ?? null,
      specialty_id: input.specialtyId ?? null,
      convenio_id: input.convenioId ?? null,
      attributes: mergedAttrs,
      active: suppressed ? false : (input.active ?? true),
      source_synced_at: input.sourceSyncedAt ?? new Date().toISOString(),
    }),
  });
  return rows[0];
}

// ---------- Agenda (espelho) ----------

export async function listMirrorSlots(input: {
  specialtyId?: string;
  from?: string;
  to?: string;
  status?: string;
  limit?: number;
} = {}): Promise<ClinicSlot[]> {
  return rpc<ClinicSlot[]>("clinic_list_slots", {
    p_clinic: clinicId(),
    p_specialty_id: input.specialtyId ?? null,
    p_from: input.from ?? null,
    p_to: input.to ?? null,
    p_status: input.status ?? "AVAILABLE",
    p_limit: input.limit ?? 50,
  });
}

// Consulta direta à tabela com filtro de origem — usada pela oferta da
// agenda unificada. A RPC clinic_list_slots não filtra source e tem
// cap rígido de 200: slots XCLINIC sem classificação esgotariam a
// janela e deixariam os slots WA_AKG classificados de fora (starvation,
// confirmado na FASE 3.3-B). Aqui a filtragem por origem acontece no
// banco, antes da paginação.
export async function listSlotsBySource(input: {
  source: string;
  status?: string;
  from?: string;
  to?: string;
  professionalId?: string;
  limit?: number;
  offset?: number;
}): Promise<ClinicSlot[]> {
  const filters = [
    scope({
      select: "id,clinic_id,source,source_slot_key,service,starts_at,ends_at,status,professional_id,specialty_id,is_local_request,source_synced_at",
      source: `eq.${input.source}`,
      order: "starts_at.asc",
      limit: String(Math.min(input.limit ?? 500, 1000)),
      offset: String(input.offset ?? 0),
    }),
  ];
  if (input.status) filters.push(`status=eq.${input.status}`);
  if (input.from) filters.push(`starts_at=gte.${input.from}`);
  if (input.to) filters.push(`starts_at=lte.${input.to}`);
  if (input.professionalId) filters.push(`professional_id=eq.${input.professionalId}`);
  return store<ClinicSlot[]>(`clinic_slots?${filters.join("&")}`, { method: "GET" });
}

// clinic_slots.attributes (migration 202612110001) é opcional: sem ela
// o sync simplesmente não grava a observação do XClinic — mesmo padrão
// de capacidade opcional de slot-agenda.ts.
let slotAttrsProbe: Promise<boolean> | null = null;
export function slotAttributesSupported(): Promise<boolean> {
  slotAttrsProbe ??= store<unknown[]>(
    `clinic_slots?${scope({ select: "attributes", limit: "1" })}`,
    { method: "GET" },
  ).then(() => true).catch(() => false);
  return slotAttrsProbe;
}

// attributes.id → attributes para um conjunto de slots. Retorna null
// quando a coluna ainda não existe (migração pendente).
export async function listSlotAttributes(ids: string[]): Promise<Map<string, Record<string, unknown>> | null> {
  if (!ids.length || !(await slotAttributesSupported())) return null;
  const out = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await store<Array<{ id: string; attributes: Record<string, unknown> | null }>>(
      `clinic_slots?${scope({ id: `in.(${chunk.join(",")})`, select: "id,attributes" })}`,
      { method: "GET" },
    );
    for (const r of rows) if (r.attributes) out.set(r.id, r.attributes);
  }
  return out;
}

export async function upsertSlot(input: {
  source: string;
  sourceSlotKey: string;
  sourceBookId?: string;
  sourceScheduleId?: string;
  professionalId?: string;
  specialtyId?: string;
  service?: string;
  startsAt: string;
  endsAt?: string;
  sourceStatus?: string;
  status?: ClinicSlot["status"];
  isLocalRequest?: boolean;
  sourceSyncedAt?: string;
  attributes?: Record<string, unknown>;
}): Promise<ClinicSlot> {
  const withAttrs = input.attributes !== undefined && (await slotAttributesSupported());
  const rows = await store<ClinicSlot[]>("clinic_slots?on_conflict=clinic_id,source,source_slot_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({
      clinic_id: clinicId(),
      source: input.source,
      source_slot_key: input.sourceSlotKey,
      source_book_id: input.sourceBookId ?? null,
      source_schedule_id: input.sourceScheduleId ?? null,
      professional_id: input.professionalId ?? null,
      specialty_id: input.specialtyId ?? null,
      service: input.service ?? null,
      starts_at: input.startsAt,
      ends_at: input.endsAt ?? null,
      source_status: input.sourceStatus ?? null,
      status: input.status ?? "AVAILABLE",
      is_local_request: input.isLocalRequest ?? false,
      source_synced_at: input.sourceSyncedAt ?? new Date().toISOString(),
      ...(withAttrs ? { attributes: input.attributes } : {}),
    }),
  });
  return rows[0];
}

export type ClinicAppointment = {
  id: string;
  clinic_id: string;
  source: string;
  source_appointment_key: string;
  slot_id: string | null;
  patient_id: string | null;
  status: "CONFIRMED" | "CANCELLED" | "COMPLETED" | "NO_SHOW";
  source_synced_at: string | null;
};

export async function upsertAppointment(input: {
  source: string;
  sourceAppointmentKey: string;
  slotId?: string;
  patientId?: string;
  status?: ClinicAppointment["status"];
  sourceSyncedAt?: string;
}): Promise<ClinicAppointment> {
  const rows = await store<ClinicAppointment[]>("clinic_appointments?on_conflict=clinic_id,source,source_appointment_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({
      clinic_id: clinicId(),
      source: input.source,
      source_appointment_key: input.sourceAppointmentKey,
      slot_id: input.slotId ?? null,
      patient_id: input.patientId ?? null,
      status: input.status ?? "CONFIRMED",
      source_synced_at: input.sourceSyncedAt ?? new Date().toISOString(),
    }),
  });
  return rows[0];
}

export type ClinicAppointmentWithPatient = ClinicAppointment & {
  patient?: { full_name: string; phone: string | null; document: string | null } | null;
  slot?: { starts_at: string; service: string | null; status: string } | null;
};

export async function listAppointments(input: { limit?: number } = {}): Promise<ClinicAppointmentWithPatient[]> {
  const params = scope({
    select: "*,patient:clinic_patients(full_name,phone,document),slot:clinic_slots(starts_at,service,status)",
    order: "created_at.desc",
  });
  const filters = [params, `limit=${Math.min(Math.max(input.limit ?? 200, 1), 500)}`];
  return store<ClinicAppointmentWithPatient[]>(`clinic_appointments?${filters.join("&")}`, { method: "GET" });
}

// ---------- Solicitações ----------

export async function requestAppointment(input: {
  patientId: string;
  slotId?: string;
  modality: "CONVENIO" | "PARTICULAR";
  consultationType?: "PRIMEIRA" | "RETORNO";
  specialtyId?: string;
  professionalId?: string;
  idempotencyKey?: string;
  attendanceContext?: Record<string, unknown>;
  conflictNote?: string;
}): Promise<{ id: string; status: AppointmentRequestStatus; idempotent: boolean; conflict?: boolean }> {
  return rpc("clinic_request_appointment", {
    p_clinic: clinicId(),
    p_patient_id: input.patientId,
    p_slot_id: input.slotId ?? null,
    p_modality: input.modality,
    p_consultation_type: input.consultationType ?? null,
    p_specialty_id: input.specialtyId ?? null,
    p_professional_id: input.professionalId ?? null,
    p_idempotency_key: input.idempotencyKey ?? null,
    p_attendance_context: input.attendanceContext ?? {},
    p_conflict_note: input.conflictNote ?? null,
  });
}

export async function listRequests(status?: AppointmentRequestStatus, limit = 50): Promise<ClinicAppointmentRequest[]> {
  const params = scope({ select: "*", order: "created_at.desc" });
  const filters = [params];
  if (status) filters.push(`status=eq.${status}`);
  filters.push(`limit=${limit}`);
  return store<ClinicAppointmentRequest[]>(`clinic_appointment_requests?${filters.join("&")}`, { method: "GET" });
}

export async function getRequest(id: string): Promise<ClinicAppointmentRequest | null> {
  const rows = await store<ClinicAppointmentRequest[]>(
    `clinic_appointment_requests?${scope({ id: `eq.${id}`, select: "*" })}&limit=1`,
    { method: "GET" },
  );
  return rows[0] ?? null;
}

// Cancelamento administrativo: somente PENDING/PENDING_SYNC podem ser
// cancelados pela recepção. CONFIRMED exige evidência oficial no XClinic.
export async function cancelRequest(id: string): Promise<ClinicAppointmentRequest | null> {
  const rows = await store<ClinicAppointmentRequest[]>(
    `clinic_appointment_requests?${scope({ id: `eq.${id}`, status: "in.(PENDING,PENDING_SYNC)" })}`,
    { method: "PATCH", body: JSON.stringify({ status: "CANCELLED" }) },
  );
  return rows[0] ?? null;
}

// ---------- Acompanhamento administrativo (auditoria) ----------
// Reutiliza clinic_attendance_results como trilha append-only de eventos.
// Eventos da recepção usam session_id='clinic-dashboard'; eventos do fluxo
// WhatsApp chegam com session_id da conversa e request_id do fluxo — por
// isso também consultamos payload->>requestId para vincular à solicitação.

export type ClinicRequestEvent = {
  id: string;
  session_id: string;
  conversation_id: string;
  request_id: string;
  patient_id: string | null;
  result: string;
  human_handoff: boolean;
  idempotency_key: string;
  payload: Record<string, unknown>;
  created_at: string;
};

const EVENT_SELECT = "id,session_id,conversation_id,request_id,patient_id,result,human_handoff,idempotency_key,payload,created_at";

export async function listRequestEvents(requestId: string): Promise<ClinicRequestEvent[]> {
  const [admin, whatsapp] = await Promise.all([
    store<ClinicRequestEvent[]>(
      `clinic_attendance_results?${scope({ request_id: `eq.${requestId}`, select: EVENT_SELECT, order: "created_at.asc" })}`,
      { method: "GET" },
    ).catch(() => [] as ClinicRequestEvent[]),
    store<ClinicRequestEvent[]>(
      `clinic_attendance_results?${scope({ "payload->>requestId": `eq.${requestId}`, select: EVENT_SELECT, order: "created_at.asc" })}`,
      { method: "GET" },
    ).catch(() => [] as ClinicRequestEvent[]),
  ]);
  const seen = new Set<string>();
  return [...admin, ...whatsapp]
    .filter(e => (seen.has(e.id) ? false : (seen.add(e.id), true)))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function recordReceptionEvent(input: {
  requestId: string;
  patientId?: string;
  action: string;
  note?: string;
  actorId: string;
  actorRole: string;
  eventId?: string;
  extraPayload?: Record<string, unknown>;
}): Promise<{ id: string; idempotent: boolean }> {
  return rpc("clinic_record_attendance_result", {
    p_clinic: clinicId(),
    p_session_id: "clinic-dashboard",
    p_conversation_id: `reception:${input.requestId}`,
    p_request_id: input.requestId,
    p_patient_id: input.patientId ?? null,
    p_result: `RECEPTION_${input.action.toUpperCase()}`,
    p_human_handoff: input.action === "HUMAN_HANDOFF",
    p_idempotency_key: `reception:${input.requestId}:${input.eventId ?? crypto.randomUUID()}`,
    p_payload: {
      action: input.action,
      note: input.note ?? null,
      actorId: input.actorId,
      actorRole: input.actorRole,
      ...input.extraPayload,
    },
  });
}

// ---------- Resultados do atendimento ----------

export async function recordAttendanceResult(input: {
  sessionId: string;
  conversationId: string;
  requestId: string;
  patientId?: string;
  menuOption?: string;
  modality?: string;
  consultationType?: string;
  specialtyId?: string;
  professionalId?: string;
  requestedSlotId?: string;
  requestedDate?: string;
  result?: string;
  humanHandoff?: boolean;
  idempotencyKey?: string;
  payload?: Record<string, unknown>;
}): Promise<{ id: string; idempotent: boolean }> {
  return rpc("clinic_record_attendance_result", {
    p_clinic: clinicId(),
    p_session_id: input.sessionId,
    p_conversation_id: input.conversationId,
    p_request_id: input.requestId,
    p_patient_id: input.patientId ?? null,
    p_menu_option: input.menuOption ?? null,
    p_modality: input.modality ?? null,
    p_consultation_type: input.consultationType ?? null,
    p_specialty_id: input.specialtyId ?? null,
    p_professional_id: input.professionalId ?? null,
    p_requested_slot_id: input.requestedSlotId ?? null,
    p_requested_date: input.requestedDate ?? null,
    p_result: input.result ?? "COMPLETED",
    p_human_handoff: input.humanHandoff ?? false,
    p_idempotency_key: input.idempotencyKey ?? null,
    p_payload: input.payload ?? {},
  });
}

// ---------- Sync ----------

export async function markSync(input: {
  source: string;
  entity: string;
  batchId: string;
  status: "SUCCESS" | "PARTIAL" | "FAILED";
  recordsIn?: number;
  recordsUpserted?: number;
  recordsSkipped?: number;
  errors?: unknown[];
  divergences?: unknown[];
}): Promise<{ ok: boolean }> {
  return rpc("clinic_sync_mark", {
    p_clinic: clinicId(),
    p_source: input.source,
    p_entity: input.entity,
    p_batch_id: input.batchId,
    p_status: input.status,
    p_records_in: input.recordsIn ?? 0,
    p_records_upserted: input.recordsUpserted ?? 0,
    p_records_skipped: input.recordsSkipped ?? 0,
    p_errors: input.errors ?? [],
    p_divergences: input.divergences ?? [],
  });
}

export async function getSyncStates(): Promise<Array<{
  source: string; entity: string; last_success_at: string | null;
  last_status: string | null; records_count: number;
}>> {
  return store(`clinic_sync_state?${scope({ select: "source,entity,last_success_at,last_status,records_count" })}`, { method: "GET" });
}

export { configured as agendaStoreConfigured };
