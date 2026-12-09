import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { agendaStoreConfigured } from "@/lib/clinic/agenda-store";
import {
  deactivateScheduleRule,
  listScheduleRules,
  materializeScheduleDay,
  materializeScheduleRange,
  upsertScheduleRule,
} from "@/lib/clinic/slot-agenda";
import { StoreError } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Actor = { user: { id: string; role: string } };

async function clinicActor(): Promise<Actor | NextResponse> {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    const session = await auth();
    access = await authorizeClinicActor(session?.user?.id, findAppUserById);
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
  return access;
}

function isResponse(v: Actor | NextResponse): v is NextResponse {
  return v instanceof NextResponse;
}

export async function GET(_request: NextRequest) {
  const access = await clinicActor();
  if (isResponse(access)) return access;
  try {
    const professionalId = _request.nextUrl.searchParams.get("professional_id")?.trim() || undefined;
    const rules = await listScheduleRules({ professionalId, activeOnly: _request.nextUrl.searchParams.get("all") !== "1" });
    return NextResponse.json({ rules }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar a programação." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const access = await clinicActor();
  if (isResponse(access)) return access;
  try {
    const body = await request.json().catch(() => ({}));

    // Materialização explícita da agenda de um dia ou de um período
    // a partir das regras semanais.
    if (body.action === "materialize") {
      const date = typeof body.date === "string" ? body.date : "";
      const result = await materializeScheduleDay(date);
      return NextResponse.json(result);
    }
    if (body.action === "materialize_range") {
      const from = typeof body.from === "string" ? body.from : "";
      const to = typeof body.to === "string" ? body.to : "";
      const result = await materializeScheduleRange(from, to);
      return NextResponse.json(result);
    }

    const rule = await upsertScheduleRule({
      id: typeof body.id === "string" ? body.id : undefined,
      professionalId: typeof body.professionalId === "string" ? body.professionalId : "",
      weekday: Number(body.weekday),
      windowStart: typeof body.windowStart === "string" ? body.windowStart : "",
      windowEnd: typeof body.windowEnd === "string" ? body.windowEnd : "",
      classification: String(body.classification ?? "").toUpperCase() as "CONSULTA" | "EXAME" | "PROCEDIMENTO" | "CIRURGIA",
      procedureId: typeof body.procedureId === "string" && body.procedureId ? body.procedureId : null,
      durationMinutes: body.durationMinutes == null ? null : Number(body.durationMinutes),
      intervalMinutes: body.intervalMinutes == null ? null : Number(body.intervalMinutes),
      validFrom: typeof body.validFrom === "string" && body.validFrom ? body.validFrom : null,
      validTo: typeof body.validTo === "string" && body.validTo ? body.validTo : null,
      active: body.active !== false,
      note: typeof body.note === "string" ? body.note.slice(0, 500) : null,
      actorId: access.user.id,
    });
    return NextResponse.json({ rule });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível salvar a programação." },
      { status },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const access = await clinicActor();
  if (isResponse(access)) return access;
  try {
    const id = request.nextUrl.searchParams.get("id")?.trim() ?? "";
    if (!id) return NextResponse.json({ error: "id é obrigatório." }, { status: 400 });
    await deactivateScheduleRule(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível desativar a programação." },
      { status },
    );
  }
}
