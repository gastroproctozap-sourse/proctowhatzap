import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { ClinicError, clinicQuery } from "@/lib/clinic/demo";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor, hasValidClinicOrigin } from "@/lib/clinic/authorization";
import { issuePatientAuthorization } from "@/lib/clinic/patient-authorization";
import { clinicCommand } from "@/lib/clinic/commands";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof ClinicError ? error.message : "Não foi possível concluir a operação." }, { status: error instanceof ClinicError ? error.status : 500 });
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
  if (!access.allowed) return NextResponse.json({ error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." }, { status: access.status });
  try {
    const query = request.nextUrl.searchParams;
    if (query.get("action") === "patients") {
      const q = query.get("q")?.trim() || "";
      if (q.length < 2 || q.length > 120) return NextResponse.json({ error: "Digite de 2 a 120 caracteres para pesquisar." }, { status: 400 });
      return NextResponse.json(await clinicQuery({ action: "patients", q }), { headers: { "Cache-Control": "no-store" } });
    }
    // A agenda demo (overview/slots) foi descontinuada: os profissionais
    // fictícios Professionals/Slots não são mais fonte de disponibilidade.
    // A agenda operacional está em /api/clinic/mirror (Supabase, MED:*).
    return NextResponse.json(
      { error: "Consulta de agenda demo descontinuada. Utilize a agenda operacional da clínica.", code: "DEMO_AGENDA_RETIRED" },
      { status: 410 },
    );
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    access = await clinicActor();
  } catch {
    return NextResponse.json({ error: "Não foi possível validar a autorização atual." }, { status: 503 });
  }
  if (!access.allowed) return NextResponse.json({ error: access.status === 401 ? "Entre com seu usuário de atendimento." : "Seu perfil não tem acesso à agenda da clínica." }, { status: access.status });
  // Only the interactive attendant session can mutate the clinic demo.
  if (!hasValidClinicOrigin(request.headers.get("origin"), process.env.BASE_URL)) return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  let body;
  try { body = clinicCommand.safeParse(await request.json()); } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  if (!body.success) return NextResponse.json({ error: "Dados inválidos. Para marcar, confirme com o paciente e registre uma observação de pelo menos 5 caracteres." }, { status: 400 });
  try {
    if (body.data.action === "authorizePatient") {
      const patient = await clinicQuery<{ exists: boolean }>({ action: "verifyPatient", patientId: body.data.patientId });
      if (!patient.exists) return NextResponse.json({ error: "Paciente não encontrado no cadastro da clínica." }, { status: 404 });
      const patientAuthorization = issuePatientAuthorization({
        userId: access.user.id,
        patientId: body.data.patientId,
        verificationNote: body.data.verificationNote,
      }, process.env.AUTH_SECRET);
      return NextResponse.json({ patientAuthorization }, { headers: { "Cache-Control": "no-store" } });
    }

    // request/confirm/cancel operavam sobre Slots→Professionals (demo
    // fictício). Solicitações reais usam /api/clinic/mirror/requests.
    return NextResponse.json(
      { error: "Operação de agenda demo descontinuada. Utilize a agenda operacional da clínica.", code: "DEMO_AGENDA_RETIRED" },
      { status: 410 },
    );
  }
  catch (error) { return failure(error); }
}
