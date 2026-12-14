import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import {
  agendaStoreConfigured,
  getSyncStates,
  listAppointments,
  listCatalog,
  listMirrorSlots,
  listPatients,
  listRequests,
  type AppointmentRequestStatus,
  type ClinicSlot,
} from "@/lib/clinic/agenda-store";
import { StoreError, store, scope } from "@/lib/supabase/store";
import { listClassifications, effectiveSlotKind, createUnifiedSlotContext, listScheduleRules, type ScheduleRule } from "@/lib/clinic/slot-agenda";
import { buildSpecialtyResolver } from "@/lib/clinic/real-agenda";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REQUEST_STATUSES = new Set(["PENDING", "PENDING_SYNC", "CONFIRMED", "CANCELLED", "REJECTED"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Consultas `id=in.(...)` são fatiadas para não estourar limites de URL
// do PostgREST quando a fila tem centenas de solicitações.
const ID_CHUNK = 100;

async function fetchByIds<T>(table: string, ids: string[], select: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const rows = await store<T[]>(
      `${table}?${scope({ id: `in.(${chunk.join(",")})`, select })}`,
      { method: "GET" },
    );
    out.push(...rows);
  }
  return out;
}

async function clinicActor() {
  const session = await auth();
  return authorizeClinicActor(session?.user?.id, findAppUserById);
}

export async function GET(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    access = await clinicActor();
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) {
    return NextResponse.json(
      { error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." },
      { status: access.status },
    );
  }
  if (!agendaStoreConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }
  try {
    const query = request.nextUrl.searchParams;
    const q = query.get("q")?.trim() || undefined;
    const statusParam = query.get("status")?.trim().toUpperCase();
    const status = statusParam && REQUEST_STATUSES.has(statusParam)
      ? (statusParam as AppointmentRequestStatus)
      : undefined;
    const dateParam = query.get("date")?.trim() || "";
    const date = DATE_RE.test(dateParam) ? dateParam : null;
    // Visualização do calendário: dia (padrão), semana ou mês — a janela
    // de datas muda, mas todas as fontes continuam as mesmas.
    const viewParam = query.get("view")?.trim().toLowerCase();
    const agendaView = viewParam === "week" || viewParam === "month" ? viewParam : "day";
    // Filtros da fila de solicitações (recepção): busca por paciente ou
    // protocolo, profissional, especialidade e data do horário solicitado.
    const rq = query.get("rq")?.trim() || "";
    const requestProfessionalId = query.get("professional_id")?.trim() || "";
    const requestSpecialtyId = query.get("specialty_id")?.trim() || "";
    const requestDateParam = query.get("request_date")?.trim() || "";
    const requestDate = DATE_RE.test(requestDateParam) ? requestDateParam : null;
    // Filtro de confirmação do paciente (resposta à campanha de lembrete).
    const confirmationParam = query.get("confirmation")?.trim().toUpperCase();
    const CONFIRMATION_FILTERS = new Set(["CONFIRMED", "CANNOT_ATTEND", "NO_REPLY", "NONE"]);
    const confirmation = confirmationParam && CONFIRMATION_FILTERS.has(confirmationParam)
      ? confirmationParam
      : undefined;

    const [patients, allRequests, sync, specialties, professionals, procedures, profSpecLinks, appointments, campaignRecipients] = await Promise.all([
      listPatients({ q, limit: 200 }),
      listRequests(undefined, 500).catch(() => []),
      getSyncStates().catch(() => []),
      listCatalog("SPECIALTY").catch(() => []),
      listCatalog("PROFESSIONAL").catch(() => []),
      listCatalog("PROCEDURE").catch(() => []),
      listCatalog("PROFESSIONAL_SPECIALTY").catch(() => []),
      listAppointments({ limit: 300 }).catch(() => []),
      // Respostas das campanhas de lembrete — vinculadas à solicitação por
      // appointment_key (`req:<id>` para pedidos WA, `XSQLA:*` para os
      // agendamentos oficiais referenciados em attendance_context).
      store<Array<{ appointment_key: string | null; status: string; response: string | null; responded_at: string | null; sent_at: string | null }>>(
        `clinic_campaign_recipients?${scope({
          select: "appointment_key,status,response,responded_at,sent_at",
          order: "created_at.desc",
          limit: "1000",
        })}`,
        { method: "GET" },
      ).catch(() => [] as Array<{ appointment_key: string | null; status: string; response: string | null; responded_at: string | null; sent_at: string | null }>),
    ]);
    // Mapa de pendências não pode depender do filtro de status da listagem.
    const pendingRequests = allRequests.filter(r => ["PENDING", "PENDING_SYNC"].includes(r.status));

    // Pacientes referenciados por solicitações — consulta direta por id,
    // independente do filtro `q` da listagem de pacientes. Cobre todas as
    // solicitações porque a busca `rq` pode filtrar por nome do paciente.
    const requestPatientIds = [...new Set(
      allRequests.map(r => r.patient_id).filter((x): x is string => !!x),
    )];
    const requestPatients = requestPatientIds.length
      ? await fetchByIds<{ id: string; full_name: string; phone: string | null; document: string | null; birth_date: string | null; identification_state: string; source: string }>(
          "clinic_patients", requestPatientIds,
          "id,full_name,phone,document,birth_date,identification_state,source",
        ).catch(() => [] as Array<{ id: string; full_name: string; phone: string | null; document: string | null; birth_date: string | null; identification_state: string; source: string }>)
      : [];
    const requestPatientById = new Map(requestPatients.map(p => [p.id, p]));

    // Conjunto de slots do dia da agenda (reutilizado no filtro por data
    // da fila quando request_date coincide com a data da agenda).
    const dayWindow = (d: string) => ({
      from: new Date(`${d}T00:00:00-03:00`).toISOString(),
      to: new Date(`${d}T23:59:59.999-03:00`).toISOString(),
    });
    // Janelas America/Sao_Paulo (UTC-3 fixo) para semana/mês.
    const spDate = (d: string) => new Date(`${d}T00:00:00-03:00`);
    const addDaysSP = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
    const rangeWindow = (() => {
      if (!date) return null;
      if (agendaView === "week") {
        const wd = new Date(Date.parse(`${date}T12:00:00-03:00`) - 3 * 3_600_000).getUTCDay();
        const from = addDaysSP(spDate(date), -((wd + 6) % 7));
        const to = addDaysSP(from, 7);
        return { from: from.toISOString(), to: new Date(to.getTime() - 1).toISOString() };
      }
      if (agendaView === "month") {
        const [y, m] = date.split("-").map(Number);
        const from = new Date(`${date.slice(0, 7)}-01T00:00:00-03:00`);
        const last = new Date(Date.UTC(y, m, 0));
        const to = new Date(`${last.getUTCFullYear()}-${String(last.getUTCMonth() + 1).padStart(2, "0")}-${String(last.getUTCDate()).padStart(2, "0")}T23:59:59.999-03:00`);
        return { from: from.toISOString(), to: to.toISOString() };
      }
      return null;
    })();
    const daySlotsP = date
      ? listMirrorSlots({ ...dayWindow(date), status: "", limit: 200 }).catch(() => [])
      : Promise.resolve([]);
    const requestDaySlotsP = requestDate && requestDate !== date
      ? listMirrorSlots({ ...dayWindow(requestDate), status: "", limit: 200 }).catch(() => [])
      : daySlotsP;
    // Semana: consulta direta à tabela (a RPC tem cap de 200 e não cobre
    // janelas maiores). Mês não precisa de slots — o resumo vem de
    // appointments + solicitações, volumes pequenos.
    const rangeSlotsP = agendaView === "week" && rangeWindow
      ? store<ClinicSlot[]>(
          `clinic_slots?${scope({
            select: "id,clinic_id,source,source_slot_key,service,starts_at,ends_at,status,professional_id,specialty_id,is_local_request,source_synced_at",
            order: "starts_at.asc",
            limit: "1000",
          })}&starts_at=gte.${rangeWindow.from}&starts_at=lte.${rangeWindow.to}`,
          { method: "GET" },
        ).catch(() => [] as ClinicSlot[])
      : Promise.resolve([] as ClinicSlot[]);
    const [daySlots, requestDaySlots, scheduleRules, rangeSlots] = await Promise.all([daySlotsP, requestDaySlotsP,
      listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]),
      rangeSlotsP,
    ]);
    // Overlay de classificação do atendente sobre os slots exibidos —
    // a classe efetiva (override ?? derivada do serviço) orienta a UI
    // e a IA; o sync do espelho nunca a sobrescreve. Cobre dia + semana.
    const dayClassifications = await listClassifications(
      [...daySlots, ...rangeSlots].map(s => s.id),
    ).catch(() => new Map());
    const requestDateSlotIds = requestDate
      ? new Set(requestDaySlots.map(s => s.id))
      : null;

    // Fila de solicitações: filtros de status, profissional, especialidade,
    // data do horário e busca por paciente/protocolo — tudo server-side.
    const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    const rqNorm = norm(rq);
    const rqDigits = rq.replace(/\D/g, "");
    const rqProtocol = /^[0-9a-f]{4,32}$/i.test(rq.replace(/[\s-]/g, ""))
      ? rq.replace(/[\s-]/g, "").toLowerCase()
      : null;
    // Resposta da campanha de lembrete por solicitação: match direto por
    // `req:<id>` (pedidos WA) ou pela chave do agendamento oficial gravada
    // em attendance_context.waConfirmation (pedidos já espelhados).
    const campaignByKey = new Map<string, { status: string; response: string | null; responded_at: string | null; sent_at: string | null }>();
    for (const cr of campaignRecipients) {
      if (cr.appointment_key && !campaignByKey.has(cr.appointment_key)) {
        campaignByKey.set(cr.appointment_key, cr);
      }
    }
    const campaignFor = (r: (typeof allRequests)[number]) => {
      const ctx = (r.attendance_context ?? {}) as Record<string, unknown>;
      const waConf = ctx.waConfirmation as Record<string, unknown> | undefined;
      const officialKey = typeof waConf?.appointmentKey === "string" ? waConf.appointmentKey : null;
      return campaignByKey.get(`req:${r.id}`)
        ?? (officialKey ? campaignByKey.get(officialKey) : undefined)
        ?? null;
    };
    const campaignBucket = (r: (typeof allRequests)[number]) => {
      const c = campaignFor(r);
      if (!c) return "NONE";
      if (c.response === "CONFIRMED") return "CONFIRMED";
      if (c.response === "CANNOT_ATTEND") return "CANNOT_ATTEND";
      return "NO_REPLY";
    };

    const requests = allRequests.filter(r => {
      if (status && r.status !== status) return false;
      if (confirmation && campaignBucket(r) !== confirmation) return false;
      if (requestProfessionalId && r.professional_id !== requestProfessionalId) return false;
      if (requestSpecialtyId && r.specialty_id !== requestSpecialtyId) return false;
      if (requestDateSlotIds) {
        if (!r.slot_id || !requestDateSlotIds.has(r.slot_id)) return false;
      }
      if (rqNorm) {
        const patient = requestPatientById.get(r.patient_id);
        const protocolMatch = rqProtocol !== null
          && r.id.replace(/-/g, "").startsWith(rqProtocol);
        const patientMatch = patient
          && (norm(patient.full_name).includes(rqNorm)
            || (rqDigits.length >= 2
              && ((patient.phone ?? "").replace(/\D/g, "").includes(rqDigits)
                || (patient.document ?? "").replace(/\D/g, "").includes(rqDigits))));
        if (!protocolMatch && !patientMatch) return false;
      }
      return true;
    });

    // Total de solicitações pendentes por slot — indica concorrência entre
    // pedidos de pacientes diferentes para o mesmo horário.
    const pendingCountBySlot = new Map<string, number>();
    for (const r of pendingRequests) {
      if (!r.slot_id) continue;
      pendingCountBySlot.set(r.slot_id, (pendingCountBySlot.get(r.slot_id) ?? 0) + 1);
    }

    // Agenda do dia selecionado: slots do espelho (disponíveis + ocupados)
    // em janela America/Sao_Paulo (UTC-3 fixo, sem horário de verão).
    // O enriquecimento é o mesmo para dia e semana — só muda a janela.
    const apptBySlot = new Map(appointments.map(a => [a.slot_id, a]));
    const pendingBySlot = new Map<string, number>();
    const pendingDetailsBySlot = new Map<string, Array<{ id: string; patient_name: string | null; protocol: string }>>();
    for (const r of pendingRequests) {
      if (!r.slot_id || !["PENDING", "PENDING_SYNC"].includes(r.status)) continue;
      pendingBySlot.set(r.slot_id, (pendingBySlot.get(r.slot_id) ?? 0) + 1);
      const list = pendingDetailsBySlot.get(r.slot_id) ?? [];
      list.push({
        id: r.id,
        patient_name: requestPatientById.get(r.patient_id)?.full_name ?? null,
        protocol: r.id.slice(0, 8).toUpperCase(),
      });
      pendingDetailsBySlot.set(r.slot_id, list);
    }
    // Especialidade efetiva com a mesma precedência da oferta real:
    // procedimento da regra/classificação > vínculo padrão do médico >
    // specialty_id materializado no slot. Carregado uma vez por request.
    const resolveSpecialty = buildSpecialtyResolver(scheduleRules, [...procedures, ...profSpecLinks]);
    const enrichAgendaSlots = (rows: ClinicSlot[]) => {
      const unifiedCtx = createUnifiedSlotContext(scheduleRules, rows);
      return rows.map(s => {
        const appt = apptBySlot.get(s.id);
        const classification = dayClassifications.get(s.id) ?? null;
        // Slots reais XCLINIC: classe efetiva pelo motor unificado
        // (override pontual > regra greedy > sem classe).
        if (s.source === "XCLINIC") {
          const info = unifiedCtx.kindFor(s, classification);
          return {
            ...s,
            classification,
            effective_kind: info.kind,
            effective_source: info.source,
            effective_rule_id: info.ruleId ?? null,
            effective_procedure_id: info.procedureId,
            effective_duration_minutes: info.durationMinutes,
            effective_specialty_id: resolveSpecialty(s, info) ?? s.specialty_id ?? null,
            appointment: appt ? { status: appt.status, patient: appt.patient ?? null } : null,
            pending_requests: pendingBySlot.get(s.id) ?? 0,
            pending_request_details: pendingDetailsBySlot.get(s.id) ?? [],
          };
        }
        return {
          ...s,
          classification,
          effective_kind: effectiveSlotKind(s, classification),
          // WA_AKG/DEMO: preserva a especialidade carimbada na
          // materialização — o resolver de vínculo padrão é só para XCLINIC.
          effective_specialty_id: s.specialty_id ?? null,
          appointment: appt
            ? { status: appt.status, patient: appt.patient ?? null }
            : null,
          pending_requests: pendingBySlot.get(s.id) ?? 0,
          pending_request_details: pendingDetailsBySlot.get(s.id) ?? [],
        };
      });
    };
    const slots = enrichAgendaSlots(daySlots);
    // rangeSlots alimenta o calendário: dia reutiliza os slots do dia,
    // semana usa a janela ampliada, mês não carrega slots (resumo vem
    // de appointments + solicitações).
    const rangeAgendaSlots = agendaView === "week"
      ? enrichAgendaSlots(rangeSlots)
      : agendaView === "day" ? slots : [];

    // Enriquece solicitações com o horário do slot e a ficha do paciente
    // (somente roles autorizados chegam aqui — dados pessoais protegidos).
    // slotStarts cobre TODAS as solicitações — fila filtrada, KPIs, mês
    // e kanban precisam do horário de qualquer status.
    const allSlotStartIds = [...new Set(allRequests.map(r => r.slot_id).filter((x): x is string => !!x))];
    let slotStarts = new Map<string, string>();
    if (allSlotStartIds.length) {
      const rows = await fetchByIds<{ id: string; starts_at: string }>(
        "clinic_slots", allSlotStartIds, "id,starts_at",
      ).catch(() => [] as Array<{ id: string; starts_at: string }>);
      slotStarts = new Map(rows.map(r => [r.id, r.starts_at]));
    }
    const enrichedRequests = requests.map(r => {
      const patient = requestPatientById.get(r.patient_id);
      const ctx = (r.attendance_context ?? {}) as Record<string, unknown>;
      const campaign = campaignFor(r);
      return {
        ...r,
        slot_starts_at: r.slot_id ? slotStarts.get(r.slot_id) ?? null : null,
        pending_on_slot: r.slot_id ? pendingCountBySlot.get(r.slot_id) ?? 0 : 0,
        convenio_name: typeof ctx.convenioName === "string" && ctx.convenioName ? ctx.convenioName : null,
        campaign: campaign
          ? { status: campaign.status, response: campaign.response, responded_at: campaign.responded_at, sent_at: campaign.sent_at }
          : null,
        patient: patient
          ? {
              full_name: patient.full_name,
              phone: patient.phone ?? null,
              document: patient.document ?? null,
              birth_date: patient.birth_date ?? null,
              identification_state: patient.identification_state,
              source: patient.source,
            }
          : null,
      };
    });

    // ---------- KPIs do dia-âncora + resumo do mês ----------
    // Tudo derivado das mesmas fontes — nenhuma contagem fictícia.
    const spDayKey = (iso: string) => new Date(Date.parse(iso) - 3 * 3_600_000).toISOString().slice(0, 10);
    const anchorDay = date ?? null;
    const requestStartInDay = (r: (typeof allRequests)[number]) => {
      if (!anchorDay || !r.slot_id) return false;
      const st = slotStarts.get(r.slot_id);
      return !!st && spDayKey(st) === anchorDay;
    };
    const dayAppointments = anchorDay
      ? appointments.filter(a => a.slot?.starts_at && spDayKey(a.slot.starts_at) === anchorDay)
      : [];
    const confirmedDay = dayAppointments.filter(a => a.status === "CONFIRMED");
    const cancelledApptDay = dayAppointments.filter(a => a.status === "CANCELLED");
    const pendingDay = anchorDay ? pendingRequests.filter(requestStartInDay) : [];
    const cancelledReqDay = anchorDay
      ? allRequests.filter(r => r.status === "CANCELLED" && requestStartInDay(r))
      : [];
    const reviewEvents = await store<Array<{ id: string }>>(
      `clinic_attendance_results?${scope({
        result: "eq.CONFIRMATION_NEEDS_REVIEW",
        select: "id",
        limit: "500",
      })}&created_at=gte.${new Date(Date.now() - 30 * 86_400_000).toISOString()}`,
      { method: "GET" },
    ).catch(() => [] as Array<{ id: string }>);
    const kpis = {
      date: anchorDay,
      total: confirmedDay.length + pendingDay.length + cancelledApptDay.length + cancelledReqDay.length,
      confirmed: confirmedDay.length,
      pending: pendingDay.length,
      cancelled: cancelledApptDay.length + cancelledReqDay.length,
      review: reviewEvents.length,
    };

    // Resumo mensal esparso: apenas dias com atividade. Itens confirmados
    // truncados em 4 por dia + contador — o detalhe fica na visão diária.
    const monthDays: Array<Record<string, unknown>> = [];
    if (agendaView === "month" && rangeWindow) {
      const byDay = new Map<string, { confirmed: Array<{ time: string; label: string; status: string }>; pending: number; cancelled: number }>();
      const bucket = (d: string) => {
        let b = byDay.get(d);
        if (!b) { b = { confirmed: [], pending: 0, cancelled: 0 }; byDay.set(d, b); }
        return b;
      };
      for (const a of appointments) {
        const st = a.slot?.starts_at;
        if (!st) continue;
        const d = spDayKey(st);
        if (d < rangeWindow.from.slice(0, 10) || d > rangeWindow.to.slice(0, 10)) continue;
        const b = bucket(d);
        if (a.status === "CONFIRMED") {
          b.confirmed.push({
            time: new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(st)),
            label: a.patient?.full_name ?? a.slot?.service ?? "Agendamento",
            status: a.status,
          });
        } else if (a.status === "CANCELLED") b.cancelled++;
      }
      for (const r of allRequests) {
        if (!["PENDING", "PENDING_SYNC", "CANCELLED"].includes(r.status) || !r.slot_id) continue;
        const st = slotStarts.get(r.slot_id);
        if (!st) continue;
        const d = spDayKey(st);
        if (d < rangeWindow.from.slice(0, 10) || d > rangeWindow.to.slice(0, 10)) continue;
        const b = bucket(d);
        if (r.status === "CANCELLED") b.cancelled++;
        else b.pending++;
      }
      for (const [d, b] of [...byDay.entries()].sort()) {
        monthDays.push({
          date: d,
          confirmed: b.confirmed.slice(0, 4),
          confirmedMore: Math.max(0, b.confirmed.length - 4),
          pending: b.pending,
          cancelled: b.cancelled,
        });
      }
    }

    // ---------- Kanban da recepção ----------
    // Colunas derivadas SOMENTE de dados reais: status da solicitação +
    // último evento administrativo (clinic_attendance_results com
    // session_id='clinic-dashboard'). Nenhuma movimentação visual altera
    // status — os cards apenas abrem a ficha/ações já existentes.
    const latestReceptionAction = new Map<string, string>();
    const kanbanIds = allRequests.map(r => r.id);
    for (let i = 0; i < kanbanIds.length; i += ID_CHUNK) {
      const chunk = kanbanIds.slice(i, i + ID_CHUNK);
      const rows = await store<Array<{ request_id: string; result: string; payload: Record<string, unknown> | null }>>(
        `clinic_attendance_results?${scope({
          request_id: `in.(${chunk.join(",")})`,
          session_id: "eq.clinic-dashboard",
          select: "request_id,result,payload",
          order: "created_at.desc",
          limit: "5000",
        })}`,
        { method: "GET" },
      ).catch(() => [] as Array<{ request_id: string; result: string; payload: Record<string, unknown> | null }>);
      for (const row of rows) {
        if (latestReceptionAction.has(row.request_id)) continue;
        const action = typeof row.payload?.action === "string"
          ? row.payload.action.toUpperCase()
          : row.result.replace(/^RECEPTION_/, "").toUpperCase();
        latestReceptionAction.set(row.request_id, action);
      }
    }
    const KANBAN_PROCESSING = new Set(["RECEIVED", "IDENTIFICATION_PENDING", "DATA_VERIFIED", "SCHEDULE_ADJUSTMENT"]);
    const kanbanStageOf = (r: (typeof allRequests)[number]) => {
      if (r.status === "CANCELLED" || r.status === "REJECTED") return "CANCELLED";
      if (r.status === "PENDING" || r.status === "PENDING_SYNC") return "PENDING";
      const action = latestReceptionAction.get(r.id);
      if (action === "CLOSED") return "DONE";
      if (action === "HUMAN_HANDOFF") return "IN_ATTENDANCE";
      if (action && KANBAN_PROCESSING.has(action)) return "WAITING_ATTENDANCE";
      return "CONFIRMED";
    };
    const kanban = allRequests.map(r => {
      const ctx = (r.attendance_context ?? {}) as Record<string, unknown>;
      const campaign = campaignFor(r);
      const service = (typeof ctx.examName === "string" && ctx.examName)
        || (typeof ctx.procedureName === "string" && ctx.procedureName)
        || null;
      return {
        id: r.id,
        stage: kanbanStageOf(r),
        status: r.status,
        patient_id: r.patient_id,
        patient_name: requestPatientById.get(r.patient_id)?.full_name ?? null,
        professional_id: r.professional_id,
        specialty_id: r.specialty_id,
        slot_starts_at: r.slot_id ? slotStarts.get(r.slot_id) ?? null : null,
        service,
        modality: r.modality,
        consultation_type: r.consultation_type,
        conflict_note: r.conflict_note,
        created_at: (r as { created_at?: string }).created_at ?? "",
        campaign: campaign ? { response: campaign.response } : null,
      };
    });

    return NextResponse.json(
      { patients, requests: enrichedRequests, sync, catalog: { specialties, professionals, procedures }, kpis, kanban, agenda: { date, view: agendaView, from: rangeWindow?.from ?? (date ? dayWindow(date).from : null), to: rangeWindow?.to ?? (date ? dayWindow(date).to : null), slots, rangeSlots: rangeAgendaSlots, appointments, month: monthDays } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível consultar a base operacional." },
      { status },
    );
  }
}
