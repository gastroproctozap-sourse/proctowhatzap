import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { storeConfigured } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";

// Auth compartilhada das rotas /api/clinic/campaigns — mesmo critério
// das demais rotas clínicas (authorizeClinicActor + Supabase operacional).
export async function campaignActor() {
  if (isControlledTestMode()) {
    return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  }
  let access;
  try {
    const session = await auth();
    access = await authorizeClinicActor(session?.user?.id, findAppUserById);
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) {
    return NextResponse.json(
      { error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso às campanhas da clínica." },
      { status: access.status },
    );
  }
  if (!storeConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }
  return access;
}

export function isResponse(v: unknown): v is NextResponse {
  return v instanceof NextResponse;
}
