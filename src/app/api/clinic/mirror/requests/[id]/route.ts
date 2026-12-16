import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor, hasValidClinicOrigin } from "@/lib/clinic/authorization";
import {
  agendaStoreConfigured,
  cancelRequest,
  getRequest,
  listRequestEvents,
  recordReceptionEvent,
} from "@/lib/clinic/agenda-store";
import { store, scope, StoreError } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Ações administrativas da recepção — apenas registro de acompanhamento.
// Nenhuma delas altera o status oficial da solicitação, exceto "cancelled",
// que apenas transiciona PENDING/PENDING_SYNC → CANCELLED. Não existe ação
// de confirmação: CONFIRMED exige evidência oficial no XClinic.
const ACTIONS = new Set([
  "RECEIVED",
  "IDENTIFICATION_PENDING",
  "DATA_VERIFIED",
  "HUMAN_HANDOFF",
  "SCHEDULE_ADJUSTMENT",
  "CLOSED",
  "CANCELLED",
]);

const ACTION_LABELS: Record<string, string> = {
  RECEIVED: "Solicitação recebida",
  IDENTIFICATION_PENDING: "Identificação pendente",
  DATA_VERIFIED: "Dados conferidos",
  HUMAN_HANDOFF: "Encaminhamento para atendimento humano",
  SCHEDULE_ADJUSTMENT: "Necessidade de ajuste de horário",
  CLOSED: "Solicitação encerrada",
  CANCELLED: "Solicitação cancelada",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FLOW_EVENT_LABELS: Record<string, string> = {
  REQUEST_REGISTERED: "Solicitação registrada via WhatsApp",
  COMPLETED: "Atendimento concluído no fluxo",
};

async function clinicActor() {
  const session = await auth();
  return authorizeClinicActor(session?.user?.id, findAppUserById);
}

type ClinicAccess = Awaited<ReturnType<typeof clinicActor>>;

function deniedResponse(access: Extract<ClinicAccess, { allowed: false }>) {
  return NextResponse.json(
    { error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." },
    { status: access.status },
  );
}

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    access = await clinicActor();
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) return deniedResponse(access);
  if (!agendaStoreConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
  try {
    const request = await getRequest(id);
    if (!request) return NextResponse.json({ error: "Solicitação não encontrada." }, { status: 404 });

    const [patientRows, slotRows, events] = await Promise.all([
      store<Array<{ id: string; full_name: string; phone: string | null; document: string | null; birth_date: string | null; identification_state: string; source: string; source_patient_id: string | null; created_at: string }>>(
        `clinic_patients?${scope({ id: `eq.${request.patient_id}`, select: "id,full_name,phone,document,birth_date,identification_state,source,source_patient_id,created_at" })}&limit=1`,
        { method: "GET" },
      ).catch(() => []),
      request.slot_id
        ? store<Array<{ id: string; starts_at: string; ends_at: string | null; service: string | null; status: string; source: string; source_slot_key: string }>>(
            `clinic_slots?${scope({ id: `eq.${request.slot_id}`, select: "id,starts_at,ends_at,service,status,source,source_slot_key" })}&limit=1`,
            { method: "GET" },
          ).catch(() => [])
        : Promise.resolve([]),
      listRequestEvents(id),
    ]);

    const ctx = (request.attendance_context ?? {}) as Record<string, unknown>;
    return NextResponse.json(
      {
        request: {
          ...request,
          slot_starts_at: slotRows[0]?.starts_at ?? null,
          slot_ends_at: slotRows[0]?.ends_at ?? null,
          slot_service: slotRows[0]?.service ?? null,
          slot_status: slotRows[0]?.status ?? null,
          slot_source: slotRows[0]?.source ?? null,
          convenio_name: typeof ctx.convenioName === "string" && ctx.convenioName ? ctx.convenioName : null,
          exam_name: typeof ctx.examName === "string" && ctx.examName ? ctx.examName : null,
        },
        patient: patientRows[0] ?? null,
        events: events.map(e => ({
          ...e,
          label: e.session_id === "clinic-dashboard"
            ? (ACTION_LABELS[String(e.payload?.action ?? "").toUpperCase()] ?? e.result)
            : (FLOW_EVENT_LABELS[e.result] ?? "Evento do fluxo de atendimento"),
          kind: e.session_id === "clinic-dashboard" ? "reception" : "whatsapp",
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível consultar a solicitação." },
      { status },
    );
  }
}

export async function POST(request: NextRequest, { params }: Params) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    access = await clinicActor();
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) return deniedResponse(access);
  if (!hasValidClinicOrigin(request.headers.get("origin"), process.env.BASE_URL)) {
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  }
  if (!agendaStoreConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });

  let body: { action?: unknown; note?: unknown; event_id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  const action = typeof body.action === "string" ? body.action.toUpperCase() : "";
  if (!ACTIONS.has(action)) {
    return NextResponse.json({ error: "Ação administrativa inválida." }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const eventId = typeof body.event_id === "string" && UUID_RE.test(body.event_id) ? body.event_id : undefined;

  try {
    const existing = await getRequest(id);
    if (!existing) return NextResponse.json({ error: "Solicitação não encontrada." }, { status: 404 });

    // Cancelamento é a única ação que altera o status — e somente a partir
    // de PENDING/PENDING_SYNC. Nunca marca CONFIRMED.
    if (action === "CANCELLED") {
      if (!["PENDING", "PENDING_SYNC"].includes(existing.status)) {
        return NextResponse.json(
          { error: "Somente solicitações pendentes podem ser canceladas pela recepção." },
          { status: 409 },
        );
      }
      const updated = await cancelRequest(id);
      if (!updated) {
        return NextResponse.json(
          { error: "A solicitação mudou de situação. Recarregue e tente novamente." },
          { status: 409 },
        );
      }
    }

    const event = await recordReceptionEvent({
      requestId: id,
      patientId: existing.patient_id,
      action,
      note: note || undefined,
      actorId: access.user.id,
      actorRole: access.user.role,
      eventId,
      extraPayload: action === "CANCELLED" ? { previousStatus: existing.status } : undefined,
    });

    return NextResponse.json({ ok: true, event, status: action === "CANCELLED" ? "CANCELLED" : existing.status });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível registrar o acompanhamento." },
      { status },
    );
  }
}
