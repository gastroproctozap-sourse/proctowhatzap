import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { logger } from "../logger";
import { storeConfigured, store, scope, StoreError } from "../supabase/store";
import { exportSqlServer, type SqlServerExport } from "./sqlserver-export";
import {
  markSync,
  upsertAppointment,
  upsertCatalogItem,
  upsertPatient,
  upsertSlot,
  type CatalogKind,
} from "./agenda-store";
import { isControlledTestMode, isIsolatedDevMode } from "../runtime-mode";
import { clinicAutoConfirmEnabled, runConfirmationPipeline, runPendingConfirmationQueue } from "./confirmation-service";

// ============================================================
// sync-service.ts — SQL Server xsql (XClinic) → Supabase
// Fonte oficial: SOMENTE LEITURA. Supabase: espelho + solicitações.
// Todas as escritas são upserts idempotentes por chave de origem.
// ============================================================

export type SyncDeps = {
  exportFn?: () => Promise<SqlServerExport>;
  upsertCatalog?: typeof upsertCatalogItem;
  upsertSlotFn?: typeof upsertSlot;
  upsertPatientFn?: typeof upsertPatient;
  upsertAppointmentFn?: typeof upsertAppointment;
  markSyncFn?: typeof markSync;
  reconcileFn?: typeof reconcileSyncedMirror;
};

export type SyncSummary = {
  ok: boolean;
  exportedAt: string | null;
  counts: Record<string, number>;
  errors: string[];
};

// Origem gravada nos registros: XCLINIC (banco oficial) ou XCLINIC_DEMO
// (WhatzapClinicDemo). Nunca misturar — a demo não pode se passar por oficial.
type SyncSource = "XCLINIC" | "XCLINIC_DEMO" | "WA_AKG";

// Resolve a origem gravada nos registros. Regras:
//  - XCLINIC somente com opt-in explícito (CLINIC_SYNC_SOURCE=XCLINIC) E
//    CLINIC_SQLSERVER_CS configurada E banco conectado não-demo;
//  - banco demo → XCLINIC_DEMO;
//  - banco desconhecido → erro controlado (nunca classifica como oficial);
//  - override divergente do banco conectado → erro;
//  - WA_AKG nunca é origem de sincronização SQL Server.
export function resolveSyncSource(database?: string): SyncSource {
  const cs = process.env.CLINIC_SQLSERVER_CS ?? "";
  const envDb = /Database=([^;]+)/i.exec(cs)?.[1];
  const db = database ?? envDb ?? "WhatzapClinicDemo";
  const isDemo = /demo/i.test(db);
  const forced = process.env.CLINIC_SYNC_SOURCE?.trim();

  if (forced && forced !== "XCLINIC" && forced !== "XCLINIC_DEMO") {
    throw new StoreError(`CLINIC_SYNC_SOURCE inválido para sync SQL Server: "${forced}"`, 500);
  }
  if (forced === "XCLINIC") {
    if (isDemo) throw new StoreError("CLINIC_SYNC_SOURCE=XCLINIC diverge do banco conectado (demo)", 500);
    if (!cs.trim()) throw new StoreError("Sync XCLINIC oficial exige CLINIC_SQLSERVER_CS configurada", 500);
    return "XCLINIC";
  }
  if (forced === "XCLINIC_DEMO" && !isDemo && cs.trim()) {
    throw new StoreError("CLINIC_SYNC_SOURCE=XCLINIC_DEMO diverge do banco conectado", 500);
  }
  if (forced === "XCLINIC_DEMO") return "XCLINIC_DEMO";
  if (isDemo) return "XCLINIC_DEMO";
  // xsql é o banco XClinic de homologação designado — origem oficial
  // de agenda/pacientes quando o demo não é a fonte operacional.
  if (/^xsql$/i.test(db)) return "XCLINIC";
  throw new StoreError(`Banco de origem não classificado para sync: "${db}"`, 500);
}

function safeSyncSource(): SyncSource {
  try { return resolveSyncSource(); } catch { return "XCLINIC_DEMO"; }
}

// Slots demo não são mais importados — slotStatus removido junto.

// Slots/profissionais demo (Professionals→Slots) NÃO são importados:
// são disponibilidade fictícia sem médico MED de origem. Pacientes e
// agendamentos demo também não entram — só o cadastro oficial
// (MEDICOS, ESPECIALIDADES, CONVENIOS, PROCEDIMENTOS) é espelhado.
// A agenda real do XClinic (xsql: LIVROS/HORARIOS) é importada abaixo.

// Mapeamento puro export → operações ordenadas (testável sem rede).
export function buildSyncPlan(data: SqlServerExport) {
  const catalog: Array<{ kind: CatalogKind; sourceId: string; name: string; code?: string; specialtyIdKey?: string; professionalIdKey?: string; convenioIdKey?: string; attributes?: Record<string, unknown>; active?: boolean }> = [];
  const patients: Array<{ sourcePatientId: string; fullName: string; phone?: string; document?: string; birthDate?: string }> = [];
  const slots: Array<{ sourceSlotKey: string; professionalIdKey?: string; specialtyIdKey?: string; service?: string; startsAt: string; endsAt?: string | null; sourceStatus?: string | null; status: string; sourceBookId?: string; sourceScheduleId?: string; attributes?: Record<string, unknown> }> = [];
  const appointments: Array<{ sourceAppointmentKey: string; slotKey: string; patientKey: string; status: string }> = [];

  for (const s of data.specialties ?? []) {
    if (!s.ativo) continue;
    catalog.push({ kind: "SPECIALTY", sourceId: `ESPEC:${s.ESPECID}`, name: s.DESCRICAO, code: String(s.ESPECID), attributes: { fixtureOnly: s.fixtureOnly } });
  }
  for (const m of data.medicos ?? []) {
    // Médico suspenso (SUSPENSO='S' → ativo=false) entra no catálogo como
    // inativo: preserva a identidade MED:{id} sem habilitar regras/oferta.
    catalog.push({ kind: "PROFESSIONAL", sourceId: `MED:${m.MEDICOID}`, name: m.NOME, code: m.CRM, attributes: { tipo: m.TIPO, fixtureOnly: m.fixtureOnly }, active: m.ativo });
  }
  const medicosExportados = new Set((data.medicos ?? []).map(m => m.MEDICOID));
  for (const ms of data.medicoSpec ?? []) {
    // Vínculo de médico fora do export (sem agenda ativa) não entra —
    // evita itens PROFESSIONAL_SPECIALTY órfãos no catálogo.
    if (!medicosExportados.has(ms.MEDICOID)) continue;
    catalog.push({ kind: "PROFESSIONAL_SPECIALTY", sourceId: `MS:${ms.MEDICOID}:${ms.ESPECID}`, name: `MED:${ms.MEDICOID} ↔ ESPEC:${ms.ESPECID}`, professionalIdKey: `MED:${ms.MEDICOID}`, specialtyIdKey: `ESPEC:${ms.ESPECID}`, attributes: { padrao: ms.PADRAO, fixtureOnly: ms.fixtureOnly } });
  }
  for (const c of data.convenios ?? []) {
    catalog.push({ kind: "CONVENIO", sourceId: `CONV:${c.CONVENIOID}`, name: c.DESCRICAO, code: c.CONVENIOCOD, attributes: { fixtureOnly: c.fixtureOnly }, active: c.ativo });
  }
  for (const p of data.convenioPlanos ?? []) {
    if (!p.ativo) continue;
    catalog.push({ kind: "CONVENIO_PLAN", sourceId: `PLAN:${p.CONVENIOID}:${p.PLANOID}`, name: p.PLANODESCRICAO, convenioIdKey: `CONV:${p.CONVENIOID}`, attributes: { fixtureOnly: p.fixtureOnly } });
  }
  for (const pr of data.procedimentos ?? []) {
    if (!pr.ativo) continue;
    catalog.push({ kind: "PROCEDURE", sourceId: `PROC:${pr.id}`, name: pr.descricao, code: pr.codigo, specialtyIdKey: pr.especialidadeId != null ? `ESPEC:${pr.especialidadeId}` : undefined, attributes: { tipo: pr.tipo, fixtureOnly: pr.fixtureOnly } });
  }

  // Agenda real XClinic: cada linha de HORARIOS vira um slot XCLINIC.
  // Chave determinística XSQL:{LIVROID}:{DATA}:{HORA}:{CONTADOR} —
  // re-sync é idempotente e nunca toca slots WA_AKG/XCLINIC_DEMO.
  const medPorLivro = new Map<number, number>();
  for (const lm of data.livroMedicos ?? []) medPorLivro.set(lm.LIVROID, lm.MEDICOID);
  const intervaloMin = new Map<string, number>();
  for (const li of data.livroIntervalos ?? []) {
    if (li.INTERVALO != null) intervaloMin.set(`${li.LIVROID}:${li.CONTADOR}`, li.INTERVALO);
  }
  // HORA tem três codificações observadas no xsql (INFERIDO — ver
  // homologação FASE 3.2 e carga real de 04/12/2026):
  //  - livro 1: HHMM (630→06:30);
  //  - livros 2-5: minutos desde 00:00 + 240*CONTADOR (660→07:00);
  //  - agenda real (livros 3/17/32, CONTADOR=0): segundos desde
  //    00:00 (28800→08:00, passo de 900→15min).
  // A detecção é por grupo (LIVROID,CONTADOR): HHMM válido → hhmm;
  // senão, todos divisíveis por 60 com magnitude de segundos → sec;
  // caso contrário, minutos com offset. Valor fora de faixa é
  // descartado (nunca inventado).
  const gruposHora = new Map<string, number[]>();
  for (const hr of data.horarios ?? []) {
    const k = `${hr.LIVROID}:${hr.CONTADOR}`;
    const arr = gruposHora.get(k) ?? [];
    arr.push(hr.HORA);
    gruposHora.set(k, arr);
  }
  const modoHora = new Map<string, "hhmm" | "min" | "sec">();
  for (const [k, horas] of gruposHora) {
    const todasHhmm = horas.every(h => Number.isInteger(h) && h % 100 < 60 && Math.floor(h / 100) <= 23);
    if (todasHhmm) { modoHora.set(k, "hhmm"); continue; }
    // Segundos: múltiplos de 60 (minuto inteiro em segundos) e
    // grandeza incompatível com minutos (>= 1h em segundos).
    const todosSegundos = horas.every(h => Number.isInteger(h) && h % 60 === 0 && h / 60 < 24 * 60)
      && horas.some(h => h >= 3600);
    modoHora.set(k, todosSegundos ? "sec" : "min");
  }
  const decodeHora = (livro: number, contador: number, hora: number): string | null => {
    const modo = modoHora.get(`${livro}:${contador}`) ?? "hhmm";
    const totalMin = modo === "hhmm"
      ? Math.floor(hora / 100) * 60 + (hora % 100)
      : modo === "sec"
        ? hora / 60
        : hora - 240 * contador;
    if (!Number.isInteger(totalMin) || totalMin < 0 || totalMin >= 24 * 60) return null;
    return `${String(Math.floor(totalMin / 60)).padStart(2, "0")}:${String(totalMin % 60).padStart(2, "0")}`;
  };
  for (const hr of data.horarios ?? []) {
    const dateISO = String(hr.DATA).slice(0, 10);
    const hm = decodeHora(hr.LIVROID, hr.CONTADOR, hr.HORA);
    if (!hm) continue; // horário fora de faixa — não importar com hora inventada
    const startsAt = `${dateISO}T${hm}:00-03:00`;
    // ends_at derivado de LIVROSINTERVALOS.INTERVALO (espaçamento da grade,
    // ex.: 30min). INFERIDO: grade contígua cobre HORAINICIO..HORAFINAL sem
    // lacunas; PERIODOUTILIZACAO não é assumido como duração de slot.
    const intervalo = intervaloMin.get(`${hr.LIVROID}:${hr.CONTADOR}`);
    const endsAt = intervalo != null
      ? new Date(Date.parse(startsAt) + intervalo * 60_000).toISOString()
      : null;
    const st = (hr.STATUS ?? "").trim().toUpperCase();
    const status = st === "L" ? "AVAILABLE" : st === "O" ? "BOOKED" : "BLOCKED";
    // MEDREAID (por linha de HORARIOS) é o vínculo autoritativo
    // livro/horário → médico; LIVINTLIMMEDICOS é fallback para linhas
    // antigas sem MEDREAID (só cobre o livro 1, dados de 2013).
    const medId = hr.MEDREAID ?? medPorLivro.get(hr.LIVROID);
    // Observação do horário (MOTIVOBLOQUEIO + observbloq): a recepção
    // pode gravar o protocolo WA-AKG-* — vínculo explícito slot ↔
    // solicitação usado pela conciliação de confirmações.
    const obs = [hr.MOTIVOBLOQUEIO, hr.observbloq]
      .map(v => (v ?? "").replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" | ");
    slots.push({
      attributes: { xclinic_obs: obs || null },
      sourceSlotKey: `XSQL:${hr.LIVROID}:${dateISO}:${hr.HORA}:${hr.CONTADOR}`,
      professionalIdKey: medId != null ? `MED:${medId}` : undefined,
      startsAt,
      endsAt,
      sourceStatus: st || null,
      status,
      sourceBookId: String(hr.LIVROID),
      sourceScheduleId: String(hr.CONTADOR),
    });
  }

  // Agendamentos oficiais XClinic (HORARIOS.HORREQID → PACIENTE).
  // Somente STATUS='O' (ocupado) com paciente resolvido vira
  // clinic_appointments CONFIRMED — base da conciliação com
  // solicitações WA_AKG (confirmation-service). A chave do slot é
  // idêntica à dos slots importados acima, permitindo o match por
  // slot_id. sourceAppointmentKey deriva do HORREQID (único por
  // reserva); remarcação gera nova chave — limitação conhecida:
  // agendamento antigo permanece CONFIRMED até reconciliação manual.
  const seenSyncPatients = new Set<string>();
  for (const a of data.appointments ?? []) {
    const st = (a.STATUS ?? "").trim().toUpperCase();
    if (st !== "O" || a.PACIENTEID == null || !a.NOME?.trim()) continue;
    const patientKey = `PAC:${a.UNIDADEID ?? 0}:${a.PACIENTEID}`;
    if (!seenSyncPatients.has(patientKey)) {
      seenSyncPatients.add(patientKey);
      patients.push({
        sourcePatientId: patientKey,
        fullName: a.NOME.trim(),
        phone: [a.DDD, a.TELEFONE].map(v => (v ?? "").replace(/\D/g, "")).filter(Boolean).join("") || undefined,
        document: a.DOCUMENTO?.trim() || undefined,
        birthDate: a.DATANASC ?? undefined,
      });
    }
    const dateISO = String(a.DATA).slice(0, 10);
    appointments.push({
      sourceAppointmentKey: `XSQLA:${a.HORREQID}`,
      slotKey: `XSQL:${a.LIVROID}:${dateISO}:${a.HORA}:${a.CONTADOR}`,
      patientKey,
      status: "CONFIRMED",
    });
  }
  return { catalog, patients, slots, appointments };
}

// ------------------------------------------------------------
// Reconciliação do espelho — o upsert nunca remove o que a origem
// apagou, então sem esta etapa o espelho acumula fantasmas de
// syncs antigos (slots de livros desativados, agendamentos
// cancelados no XClinic, profissionais sem agenda). Executada ao
// final de cada sync, somente para a origem sincronizada.
// ------------------------------------------------------------

const RECONCILE_PAGE = 1000;

async function pagedRows<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; offset < 60000; offset += RECONCILE_PAGE) {
    const sep = path.includes("?") ? "&" : "?";
    const rows = await store<T[]>(`${path}${sep}limit=${RECONCILE_PAGE}&offset=${offset}`, { method: "GET" });
    out.push(...rows);
    if (rows.length < RECONCILE_PAGE) break;
  }
  return out;
}

async function patchByIds(table: "clinic_slots" | "clinic_appointments" | "clinic_catalog_items", ids: string[], body: Record<string, unknown>): Promise<void> {
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    await store(`${table}?id=in.(${chunk.join(",")})`, { method: "PATCH", body: JSON.stringify(body) });
  }
}

// Início da janela exportada (DATA >= hoje-1ano, horário da clínica
// UTC-3) — mesmo recorte do sync-export.ps1. Slots fora dela são
// histórico profundo e não são reconciliados.
function exportWindowStartISO(): string {
  const nowSP = new Date(Date.now() - 3 * 3600_000);
  const y = nowSP.getUTCFullYear() - 1;
  const m = String(nowSP.getUTCMonth() + 1).padStart(2, "0");
  const d = String(nowSP.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}T00:00:00-03:00`;
}

export async function reconcileSyncedMirror(
  source: SyncSource,
  plan: ReturnType<typeof buildSyncPlan>,
): Promise<{ slotsCancelled: number; appointmentsCancelled: number; professionalsDeactivated: number }> {
  const out = { slotsCancelled: 0, appointmentsCancelled: 0, professionalsDeactivated: 0 };
  if (!storeConfigured()) return out;

  // a) Slots da origem ausentes do export atual → CANCELLED
  //    (mantém o histórico, mas nunca mais ofertáveis).
  const windowStart = exportWindowStartISO();
  const existingSlots = await pagedRows<{ id: string; source_slot_key: string; status: string }>(
    `clinic_slots?${scope({ select: "id,source_slot_key,status", source: `eq.${source}`, starts_at: `gte.${windowStart}`, order: "starts_at.asc" })}`,
  );
  const planSlotKeys = new Set(plan.slots.map(s => s.sourceSlotKey));
  const staleSlotIds = existingSlots
    .filter(s => !planSlotKeys.has(s.source_slot_key) && s.status !== "CANCELLED" && s.status !== "PAST")
    .map(s => s.id);
  if (staleSlotIds.length) {
    await patchByIds("clinic_slots", staleSlotIds, { status: "CANCELLED", source_synced_at: new Date().toISOString() });
    out.slotsCancelled = staleSlotIds.length;
  }

  // b) Agendamentos oficiais CONFIRMED ausentes do export → CANCELLED
  //    (remarcação/cancelamento no XClinic remove a linha da origem).
  const existingAppts = await pagedRows<{ id: string; source_appointment_key: string; status: string }>(
    `clinic_appointments?${scope({ select: "id,source_appointment_key,status", source: `eq.${source}`, status: "eq.CONFIRMED" })}`,
  );
  const planApptKeys = new Set(plan.appointments.map(a => a.sourceAppointmentKey));
  const staleApptIds = existingAppts.filter(a => !planApptKeys.has(a.source_appointment_key)).map(a => a.id);
  if (staleApptIds.length) {
    await patchByIds("clinic_appointments", staleApptIds, { status: "CANCELLED" });
    out.appointmentsCancelled = staleApptIds.length;
  }

  // c) Profissionais ativos fora do export → active=false. O cadastro
  //    MEDICOS tem milhares de registros inativos/duplicados; só quem
  //    tem agenda na janela permanece sincronizado. Reversível: se o
  //    médico voltar a ter horários, o próximo upsert o reativa.
  const existingProfs = await pagedRows<{ id: string; source_id: string | null; active: boolean }>(
    `clinic_catalog_items?${scope({ select: "id,source_id,active", kind: "eq.PROFESSIONAL", source: `eq.${source}`, active: "eq.true" })}`,
  );
  const exportedProfSourceIds = new Set(plan.catalog.filter(c => c.kind === "PROFESSIONAL").map(c => c.sourceId));
  const staleProfIds = existingProfs
    .filter(p => p.source_id && !exportedProfSourceIds.has(p.source_id))
    .map(p => p.id);
  if (staleProfIds.length) {
    await patchByIds("clinic_catalog_items", staleProfIds, { active: false });
    out.professionalsDeactivated = staleProfIds.length;
  }

  return out;
}

const docDigits = (v: unknown) => String(v ?? "").replace(/\D/g, "");

// Mescla identidades WA_AKG → XCLINIC por CPF (documento).
// O bot coleta nome+CPF; quando a recepção cadastra o mesmo CPF no
// XClinic, o sync une as identidades: solicitações, agendamentos e
// eventos WA passam a apontar para o paciente oficial e o registro WA
// vira tombstone (metadata.merged_into) — nunca é apagado, preserva
// histórico e auditoria. Roda só em sync XCLINIC oficial.
export async function mergeWaPatientsByDocument(): Promise<{ merged: number; repointed: number }> {
  const out = { merged: 0, repointed: 0 };
  if (!storeConfigured()) return out;

  // Pacientes WA_AKG com documento ainda não mesclados.
  const waPatients: Array<{ id: string; document: string | null; metadata: Record<string, unknown> | null }> = [];
  for (let offset = 0; offset < 20000; offset += 1000) {
    const rows = await store<Array<{ id: string; document: string | null; metadata: Record<string, unknown> | null }>>(
      `clinic_patients?${scope({ select: "id,document,metadata", source: "eq.WA_AKG", document: "not.is.null" })}&limit=1000&offset=${offset}`,
      { method: "GET" },
    );
    waPatients.push(...rows.filter(r => !r.metadata?.merged_into));
    if (rows.length < 1000) break;
  }
  const waByDoc = new Map<string, { id: string; metadata: Record<string, unknown> | null }>();
  for (const p of waPatients) {
    const d = docDigits(p.document);
    if (d.length === 11 && !waByDoc.has(d)) waByDoc.set(d, { id: p.id, metadata: p.metadata });
  }
  if (!waByDoc.size) return out;

  // Pacientes oficiais XCLINIC com documento — mapa CPF → uuid.
  const xByDoc = new Map<string, string>();
  for (let offset = 0; offset < 20000; offset += 1000) {
    const rows = await store<Array<{ id: string; document: string | null }>>(
      `clinic_patients?${scope({ select: "id,document", source: "eq.XCLINIC", document: "not.is.null" })}&limit=1000&offset=${offset}`,
      { method: "GET" },
    );
    for (const r of rows) {
      const d = docDigits(r.document);
      if (d.length === 11 && !xByDoc.has(d)) xByDoc.set(d, r.id);
    }
    if (rows.length < 1000) break;
  }
  if (!xByDoc.size) return out;

  const now = new Date().toISOString();
  for (const [doc, wa] of waByDoc) {
    const xid = xByDoc.get(doc);
    if (!xid || xid === wa.id) continue;
    try {
      // Re-aponta todas as referências à identidade oficial.
      for (const table of ["clinic_appointment_requests", "clinic_appointments", "clinic_attendance_results"] as const) {
        await store(`${table}?${scope({ patient_id: `eq.${wa.id}` })}`, {
          method: "PATCH",
          body: JSON.stringify({ patient_id: xid }),
        });
      }
      out.repointed++;
      // Tombstone: marca a origem WA como mesclada (sem apagar).
      await store(`clinic_patients?${scope({ id: `eq.${wa.id}` })}`, {
        method: "PATCH",
        body: JSON.stringify({
          metadata: { ...(wa.metadata ?? {}), merged_into: xid, merged_at: now, merge_source: "xclinic_sync" },
        }),
      });
      out.merged++;
    } catch (e) {
      logger.warn("ClinicSync", `merge paciente WA falhou (${wa.id}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

let running = false;

// Interruptor controlado de indisponibilidade da origem: basta criar o
// arquivo data/clinic-sync-offline para simular SQL Server fora do ar.
// Afeta SOMENTE a sincronização — nenhum outro componente é alterado.
export function clinicSyncOfflineFlagPath(): string {
  return path.join(process.cwd(), "data", "clinic-sync-offline");
}

export function clinicSyncOffline(): boolean {
  return existsSync(clinicSyncOfflineFlagPath());
}

export async function runClinicSync(deps: SyncDeps = {}): Promise<SyncSummary> {
  const exportFn = deps.exportFn ?? exportSqlServer;
  const upCat = deps.upsertCatalog ?? upsertCatalogItem;
  const upSlot = deps.upsertSlotFn ?? upsertSlot;
  const upPatient = deps.upsertPatientFn ?? upsertPatient;
  const upAppt = deps.upsertAppointmentFn ?? upsertAppointment;
  const mark = deps.markSyncFn ?? markSync;
  const reconcile = deps.reconcileFn ?? reconcileSyncedMirror;

  const summary: SyncSummary = { ok: false, exportedAt: null, counts: {}, errors: [] };
  if (running) return { ...summary, errors: ["sync already running"] };
  running = true;
  const batchId = randomUUID();
  try {
    if (clinicSyncOffline()) {
      const msg = "Sincronização suspensa: SQL Server indisponível (modo offline controlado).";
      summary.errors.push(msg);
      await mark({ source: safeSyncSource(), entity: "export", batchId, status: "FAILED", errors: [msg] }).catch(() => {});
      logger.warn("ClinicSync", "sync suspensa por modo offline controlado");
      // A fila de confirmações WhatsApp depende só de Supabase + WhatsApp.
      await runPendingConfirmationQueue();
      return summary;
    }
    const data = await exportFn();
    summary.exportedAt = data.exportedAt;
    const source = resolveSyncSource(data.database);
    const plan = buildSyncPlan(data);

    // 1) Catálogo — especialidades e médicos primeiro (UUIDs são necessários
    //    para os vínculos). Mapa sourceId -> uuid por kind.
    const uuidByKey = new Map<string, string>();
    const catalogOrdered = [
      ...plan.catalog.filter(c => c.kind === "SPECIALTY" || c.kind === "PROFESSIONAL"),
      ...plan.catalog.filter(c => c.kind !== "SPECIALTY" && c.kind !== "PROFESSIONAL"),
    ];
    let catalogOk = 0, catalogFail = 0;
    for (const item of catalogOrdered) {
      try {
        const row = await upCat({
          kind: item.kind,
          source,
          sourceId: item.sourceId,
          code: item.code,
          name: item.name,
          professionalId: item.professionalIdKey ? uuidByKey.get(`PROFESSIONAL:${item.professionalIdKey}`) : undefined,
          specialtyId: item.specialtyIdKey ? uuidByKey.get(`SPECIALTY:${item.specialtyIdKey}`) : undefined,
          convenioId: item.convenioIdKey ? uuidByKey.get(`CONVENIO:${item.convenioIdKey}`) : undefined,
          attributes: item.attributes,
          active: item.active ?? true,
          sourceSyncedAt: data.exportedAt,
        });
        uuidByKey.set(`${item.kind}:${item.sourceId}`, row.id);
        catalogOk++;
      } catch (e) {
        catalogFail++;
        summary.errors.push(`catalog ${item.sourceId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    summary.counts.catalog = catalogOk;
    await mark({ source, entity: "catalog", batchId, status: catalogFail ? "PARTIAL" : "SUCCESS", recordsIn: plan.catalog.length, recordsUpserted: catalogOk, recordsSkipped: catalogFail, errors: summary.errors.filter(e => e.startsWith("catalog")) }).catch(() => {});

    // 2) Pacientes referenciados por agendamentos oficiais
    let patOk = 0, patFail = 0;
    for (const p of plan.patients) {
      try {
        await upPatient({ source, sourcePatientId: p.sourcePatientId, fullName: p.fullName, phone: p.phone, document: p.document, birthDate: p.birthDate, identificationState: "CONFIRMED", metadata: { origin: "xclinic_sync" } });
        patOk++;
      } catch (e) { patFail++; summary.errors.push(`patient ${p.sourcePatientId}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    summary.counts.patients = patOk;
    await mark({ source, entity: "patients", batchId, status: patFail ? "PARTIAL" : "SUCCESS", recordsIn: plan.patients.length, recordsUpserted: patOk, recordsSkipped: patFail, errors: summary.errors.filter(e => e.startsWith("patient")) }).catch(() => {});

    // 2b) Mescla identidades: paciente WA_AKG com mesmo CPF do cadastro
    //     oficial vira alias — referências WA passam ao paciente XCLINIC.
    if (source === "XCLINIC") {
      try {
        const merged = await mergeWaPatientsByDocument();
        if (merged.merged) summary.counts.patientsMerged = merged.merged;
      } catch (e) {
        summary.errors.push(`patient merge: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 3) Slots — livro xsql → profissional via catálogo MED:{MEDICOID}.
    //    Livro sem vínculo (ou médico fora do export) importa o slot com
    //    professional_id=null: visível no espelho, nunca ofertável.
    let slotOk = 0, slotFail = 0, slotSkipped = 0;
    for (const s of plan.slots) {
      const profUuid = s.professionalIdKey ? uuidByKey.get(`PROFESSIONAL:${s.professionalIdKey}`) : undefined;
      if (s.professionalIdKey && !profUuid) { slotSkipped++; continue; }
      try {
        await upSlot({
          source,
          sourceSlotKey: s.sourceSlotKey,
          sourceBookId: s.sourceBookId,
          sourceScheduleId: s.sourceScheduleId,
          professionalId: profUuid,
          specialtyId: s.specialtyIdKey ? uuidByKey.get(`SPECIALTY:${s.specialtyIdKey}`) : undefined,
          service: s.service,
          startsAt: s.startsAt,
          endsAt: s.endsAt ?? undefined,
          sourceStatus: s.sourceStatus ?? undefined,
          status: s.status as "AVAILABLE" | "BOOKED" | "BLOCKED" | "CANCELLED" | "PAST",
          isLocalRequest: false,
          sourceSyncedAt: data.exportedAt,
          attributes: s.attributes,
        });
        slotOk++;
      } catch (e) { slotFail++; summary.errors.push(`slot ${s.sourceSlotKey}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    summary.counts.slots = slotOk;
    await mark({ source, entity: "slots", batchId, status: slotFail ? "PARTIAL" : "SUCCESS", recordsIn: plan.slots.length, recordsUpserted: slotOk, recordsSkipped: slotFail + slotSkipped, errors: summary.errors.filter(e => e.startsWith("slot")) }).catch(() => {});

    // 4) Agendamentos oficiais confirmados na origem — NUNCA confundidos com
    //    solicitações locais (clinic_appointment_requests fica intocado).
    let apptOk = 0, apptFail = 0, apptSkipped = 0;
    for (const a of plan.appointments) {
      try {
        // Resolve UUIDs via catálogo/pacientes já sincronizados: slot e
        // paciente são buscados por source key no próprio Supabase.
        const slotUuid = await findUuidBySourceKey("clinic_slots", source, a.slotKey);
        const patientUuid = await findUuidBySourceKey("clinic_patients", source, a.patientKey);
        if (!slotUuid || !patientUuid) { apptSkipped++; continue; }
        await upAppt({ source, sourceAppointmentKey: a.sourceAppointmentKey, slotId: slotUuid, patientId: patientUuid, status: "CONFIRMED", sourceSyncedAt: data.exportedAt });
        apptOk++;
      } catch (e) { apptFail++; summary.errors.push(`appointment ${a.sourceAppointmentKey}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    summary.counts.appointments = apptOk;
    await mark({ source, entity: "appointments", batchId, status: apptFail ? "PARTIAL" : "SUCCESS", recordsIn: plan.appointments.length, recordsUpserted: apptOk, recordsSkipped: apptFail + apptSkipped, errors: summary.errors.filter(e => e.startsWith("appointment")) }).catch(() => {});

    // 5) Reconciliação — remove do espelho o que a origem não tem mais
    //    (slots/agendamentos apagados, profissionais sem agenda). Falha
    //    aqui não invalida os upserts já gravados, mas é registrada.
    try {
      const rec = await reconcile(source, plan);
      summary.counts.staleSlotsCancelled = rec.slotsCancelled;
      summary.counts.staleAppointmentsCancelled = rec.appointmentsCancelled;
      summary.counts.professionalsDeactivated = rec.professionalsDeactivated;
      if (rec.slotsCancelled || rec.appointmentsCancelled || rec.professionalsDeactivated) {
        logger.info("ClinicSync", "reconciliação", { ...rec });
      }
    } catch (e) {
      summary.errors.push(`reconcile: ${e instanceof Error ? e.message : String(e)}`);
    }

    summary.ok = summary.errors.length === 0;
    // Marca a entidade "export" com o resultado global: sem isso uma falha
    // anterior deixaria last_status=FAILED para sempre e o painel acusaria
    // indisponibilidade mesmo após a recuperação.
    await mark({
      source,
      entity: "export",
      batchId,
      status: summary.ok ? "SUCCESS" : "PARTIAL",
      recordsIn: plan.catalog.length + plan.patients.length + plan.slots.length + plan.appointments.length,
      recordsUpserted: (summary.counts.catalog ?? 0) + (summary.counts.patients ?? 0) + (summary.counts.slots ?? 0) + (summary.counts.appointments ?? 0),
      errors: summary.errors,
    }).catch(() => {});
    logger.info("ClinicSync", "sync concluída", { ...summary.counts, errors: summary.errors.length });
    // Conciliação agendamento oficial ↔ solicitação WA + fila de envio.
    // Nunca derruba a sincronização; flag CLINIC_WA_AUTO_CONFIRM controla.
    await runConfirmationPipeline(source);
    return summary;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    summary.errors.push(msg);
    await mark({ source: safeSyncSource(), entity: "export", batchId, status: "FAILED", errors: [msg] }).catch(() => {});
    logger.warn("ClinicSync", "sync falhou", { error: msg });
    await runPendingConfirmationQueue();
    return summary;
  } finally {
    running = false;
  }
}

// Helpers de resolução tardia (slot/paciente já persistidos no Supabase).
async function findUuidBySourceKey(table: "clinic_slots" | "clinic_patients", source: string, key: string): Promise<string | null> {
  const col = table === "clinic_slots" ? "source_slot_key" : "source_patient_id";
  const rows = await store<Array<{ id: string }>>(
    `${table}?${scope({ [col]: `eq.${key}`, select: "id", limit: "1" })}`,
    { method: "GET" },
  );
  return rows[0]?.id ?? null;
}

// ------------------------------------------------------------
// Agendamento periódico — roda no servidor local da clínica,
// que é quem tem acesso à rede do SQL Server. Não depende de
// processo em nuvem. Nenhuma porta é aberta para a internet.
// ------------------------------------------------------------
let syncTimer: ReturnType<typeof setInterval> | null = null;
let initialTimer: ReturnType<typeof setTimeout> | null = null;

export function clinicSyncEnabled(): boolean {
  // A sincronização roda no serviço dedicado (sincronizacao-banco).
  // Este app só sincroniza se CLINIC_SYNC_ENABLED=true for definido
  // explicitamente — evita sync duplicado e falhas no Railway, onde
  // o SQL Server local é inalcançável.
  return process.env.CLINIC_SYNC_ENABLED === "true"
    && storeConfigured() && !isControlledTestMode() && !isIsolatedDevMode();
}

export function initClinicSync(intervalMinutes = 15): void {
  if (syncTimer || !clinicSyncEnabled()) return;
  const run = () => { void runClinicSync().catch(() => {}); };
  // Primeira sincronização pouco após o boot; depois a cada N minutos.
  initialTimer = setTimeout(run, 30_000);
  initialTimer.unref?.();
  syncTimer = setInterval(run, Math.max(intervalMinutes, 5) * 60_000);
  syncTimer.unref?.();
  logger.info("ClinicSync", `sincronização agendada a cada ${intervalMinutes}min`);
}

export function stopClinicSync(): void {
  if (initialTimer) clearTimeout(initialTimer);
  if (syncTimer) clearInterval(syncTimer);
  initialTimer = null;
  syncTimer = null;
}

// ------------------------------------------------------------
// Confirmações WhatsApp — desacopladas do sync SQL Server.
// A conciliação lê clinic_* do Supabase (já alimentado pelo
// serviço dedicado) e o envio usa a sessão WhatsApp DESTE app.
// Roda em qualquer ambiente com Supabase + flag
// CLINIC_WA_AUTO_CONFIRM=true; sem a sessão dona do pedido o item
// fica pendente sem consumir tentativa (retry no próximo ciclo).
// ------------------------------------------------------------
let confirmationTimer: ReturnType<typeof setInterval> | null = null;
let confirmationInitialTimer: ReturnType<typeof setTimeout> | null = null;

export function clinicConfirmationEnabled(): boolean {
  return clinicAutoConfirmEnabled()
    && storeConfigured() && !isControlledTestMode() && !isIsolatedDevMode();
}

export function initClinicConfirmation(intervalMinutes?: number): void {
  if (confirmationTimer) return;
  if (!clinicConfirmationEnabled()) {
    logger.info("ClinicConfirm", "pipeline desabilitado", {
      autoConfirm: clinicAutoConfirmEnabled(),
      storeConfigured: storeConfigured(),
      testMode: isControlledTestMode(),
      isolatedDev: isIsolatedDevMode(),
    });
    return;
  }
  const minutes = intervalMinutes
    ?? Math.max(Number(process.env.CLINIC_CONFIRM_INTERVAL_MINUTES) || 5, 1);
  const run = () => { void runConfirmationPipeline().catch(() => {}); };
  confirmationInitialTimer = setTimeout(run, 45_000);
  confirmationInitialTimer.unref?.();
  confirmationTimer = setInterval(run, minutes * 60_000);
  confirmationTimer.unref?.();
  logger.info("ClinicConfirm", `confirmações agendadas a cada ${minutes}min`);
}

export function stopClinicConfirmation(): void {
  if (confirmationInitialTimer) clearTimeout(confirmationInitialTimer);
  if (confirmationTimer) clearInterval(confirmationTimer);
  confirmationInitialTimer = null;
  confirmationTimer = null;
}
