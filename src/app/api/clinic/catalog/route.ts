import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { agendaStoreConfigured, listCatalog, type CatalogKind } from "@/lib/clinic/agenda-store";
import { createCatalogItem, deleteCatalogItem, linkProfessionalSpecialty, unlinkProfessionalSpecialty, updateCatalogItemAdmin } from "@/lib/clinic/slot-agenda";
import { StoreError } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Médicos não são cadastráveis pelo WA-AKG: a identidade oficial vem do
// MEDICOS do XClinic via sincronização (source_id "MED:*").
const FILTERABLE = new Set<CatalogKind>(["SPECIALTY", "PROFESSIONAL", "PROFESSIONAL_SPECIALTY", "CONVENIO", "CONVENIO_PLAN", "PROCEDURE"]);
// Tipos criáveis via POST: PROCEDURE/SPECIALTY (createCatalogItem) e
// PROFESSIONAL_SPECIALTY (linkProfessionalSpecialty) — tratados
// separadamente abaixo.

export async function GET(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  const access = await authorizeClinicActor(session?.user?.id, id => findAppUserById(id));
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
    const kind = request.nextUrl.searchParams.get("kind")?.trim().toUpperCase() as CatalogKind | null;
    // ?all=1 inclui itens inativos — uso exclusivo da administração do
    // catálogo (a IA e os fluxos continuam vendo só active=true).
    const includeInactive = request.nextUrl.searchParams.get("all") === "1";
    const items = await listCatalog(kind && FILTERABLE.has(kind) ? kind : undefined, undefined, { includeInactive });
    return NextResponse.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Não foi possível consultar o catálogo." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  const access = await authorizeClinicActor(session?.user?.id, id => findAppUserById(id));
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
    const body = await request.json().catch(() => ({}));
    const kind = String(body.kind ?? "").toUpperCase() as CatalogKind;
    // Vínculo médico ↔ especialidade — valida ambos no catálogo e
    // é idempotente (mesmo par nunca duplica).
    if (kind === "PROFESSIONAL_SPECIALTY") {
      const professionalId = typeof body.professionalId === "string" ? body.professionalId : "";
      const specialtyId = typeof body.specialtyId === "string" ? body.specialtyId : "";
      if (!professionalId || !specialtyId) {
        return NextResponse.json({ error: "professionalId e specialtyId são obrigatórios." }, { status: 400 });
      }
      const result = await linkProfessionalSpecialty({
        professionalId,
        specialtyId,
        padrao: body.padrao === true || (body.attributes as { padrao?: unknown } | undefined)?.padrao === "S",
        actorId: access.user.id,
      });
      return NextResponse.json(result, { status: result.created ? 201 : 200 });
    }
    if (kind !== "PROCEDURE" && kind !== "SPECIALTY") {
      return NextResponse.json({ error: "Tipo de item inválido." }, { status: 400 });
    }
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 120) {
      return NextResponse.json({ error: "Nome é obrigatório (até 120 caracteres)." }, { status: 400 });
    }
    // Atributos administrativos opcionais no cadastro: modalidade e
    // sinônimos — validados antes de gravar (mesmas regras do PATCH).
    const attributes = typeof body.attributes === "object" && body.attributes ? { ...(body.attributes as Record<string, unknown>) } : undefined;
    if (attributes) {
      if (attributes.modalidade !== undefined) {
        const m = String(attributes.modalidade).toUpperCase();
        if (!["CONVENIO", "PARTICULAR", "AMBAS"].includes(m)) {
          return NextResponse.json({ error: "Modalidade inválida — use CONVENIO, PARTICULAR ou AMBAS." }, { status: 400 });
        }
        attributes.modalidade = m;
      }
      if (attributes.synonyms !== undefined) {
        if (!Array.isArray(attributes.synonyms)) {
          return NextResponse.json({ error: "Sinônimos inválidos." }, { status: 400 });
        }
        attributes.synonyms = [...new Set(attributes.synonyms.map(s => String(s).trim().slice(0, 60)).filter(Boolean))].slice(0, 12);
      }
    }
    const result = await createCatalogItem({
      kind,
      name,
      code: typeof body.code === "string" && body.code.trim() ? body.code.trim().slice(0, 40) : undefined,
      specialtyId: typeof body.specialtyId === "string" && body.specialtyId ? body.specialtyId : undefined,
      attributes,
      actorId: access.user.id,
    });
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível cadastrar o item." },
      { status },
    );
  }
}

// PATCH — edição administrativa de catálogo: especialidades
// (nome/ativo, legado), procedimentos e médicos (nome onde aplicável,
// ativo/inativo, attributes.modalidade e attributes.synonyms com
// merge server-side). Vínculos usam POST idempotente com padrao.
export async function PATCH(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  const access = await authorizeClinicActor(session?.user?.id, id => findAppUserById(id));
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
    const body = await request.json().catch(() => ({}));
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) return NextResponse.json({ error: "id é obrigatório." }, { status: 400 });
    // Edição administrativa genérica: nome (exceto PROFESSIONAL),
    // ativo/inativo e attributes.modalidade/synonyms com merge
    // server-side — cobre SPECIALTY, PROCEDURE e PROFESSIONAL.
    const item = await updateCatalogItemAdmin({
      id,
      name: typeof body.name === "string" ? body.name : undefined,
      active: typeof body.active === "boolean" ? body.active : undefined,
      modality: body.modality === null ? null : typeof body.modality === "string" ? body.modality : undefined,
      modalityConsulta: body.modalityConsulta === null ? null : typeof body.modalityConsulta === "string" ? body.modalityConsulta : undefined,
      modalityExame: body.modalityExame === null ? null : typeof body.modalityExame === "string" ? body.modalityExame : undefined,
      synonyms: Array.isArray(body.synonyms) ? body.synonyms.map(String) : body.synonyms === null ? null : undefined,
      actorId: access.user.id,
    });
    return NextResponse.json({ ok: true, item });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível atualizar a especialidade." },
      { status },
    );
  }
}

// DELETE — dois alvos:
//   ?id=<linkId>   → remove vínculo PROFESSIONAL_SPECIALTY (existente);
//   ?item=<itemId> → exclui item de catálogo (PROCEDURE/SPECIALTY/
//                    PROFESSIONAL) com verificação de dependências:
//                    WA_AKG é apagado; sincronizados recebem supressão
//                    lógica para o sync não recriá-los.
export async function DELETE(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  const access = await authorizeClinicActor(session?.user?.id, id => findAppUserById(id));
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
    const itemId = request.nextUrl.searchParams.get("item")?.trim() ?? "";
    if (itemId) {
      const result = await deleteCatalogItem(itemId);
      return NextResponse.json({ ok: true, ...result });
    }
    const id = request.nextUrl.searchParams.get("id")?.trim() ?? "";
    if (!id) return NextResponse.json({ error: "id é obrigatório." }, { status: 400 });
    await unlinkProfessionalSpecialty(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível remover o vínculo." },
      { status },
    );
  }
}
