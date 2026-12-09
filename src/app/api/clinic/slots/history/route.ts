import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { agendaStoreConfigured } from "@/lib/clinic/agenda-store";
import { listClassificationHistory } from "@/lib/clinic/slot-agenda";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  const access = await authorizeClinicActor(session?.user?.id, findAppUserById);
  if (!access.allowed) {
    return NextResponse.json(
      { error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." },
      { status: access.status },
    );
  }
  if (!agendaStoreConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }
  const slotId = request.nextUrl.searchParams.get("slot_id")?.trim() ?? "";
  if (!slotId) return NextResponse.json({ error: "slot_id é obrigatório." }, { status: 400 });
  try {
    const events = await listClassificationHistory(slotId);
    return NextResponse.json({ events }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar o histórico." }, { status: 500 });
  }
}
