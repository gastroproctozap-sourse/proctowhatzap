import { NextRequest, NextResponse } from "next/server";
import { canManageKnowledge, resolveKnowledgeActor } from "@/lib/knowledge/authorization";
import { hasValidClinicOrigin } from "@/lib/clinic/authorization";
import { clinicId, rpc, scope, store, storeConfigured, StoreError } from "@/lib/supabase/store";
import { embed, splitDocument } from "@/lib/knowledge/rag";
import { z } from "zod";
import { isControlledTestMode } from "@/lib/runtime-mode";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({ id: z.uuid(), expectedVersion: z.number().int().min(0), title: z.string().trim().min(3).max(160), content: z.string().trim().min(20).max(20000), source: z.string().trim().min(3).max(300), approved: z.literal(true) }).strict();
const publishing = new Set<string>();
const lastPublish = new Map<string, number>();
function failure(error: unknown) {
  return NextResponse.json({ error: error instanceof StoreError ? error.message : "Não foi possível atualizar a base." }, { status: error instanceof StoreError ? error.status : 500 });
}
export async function GET() {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const access = await resolveKnowledgeActor();
  if (!access.allowed) return NextResponse.json({ error: access.status === 401 ? "Entre no dashboard." : "Não foi possível validar sua autorização." }, { status: access.status });
  const canEdit = canManageKnowledge(access.user);
  try { return NextResponse.json({ configured: storeConfigured(), canEdit, documents: storeConfigured() ? await rpc("ai_list_documents", { p_clinic: clinicId() }) : [] }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const access = await resolveKnowledgeActor();
  if (!access.allowed) return NextResponse.json({ error: access.status === 401 ? "Entre no dashboard." : "Não foi possível validar sua autorização." }, { status: access.status });
  if (!canManageKnowledge(access.user)) return NextResponse.json({ error: "Somente o administrador pode aprovar conteúdo da clínica." }, { status: 403 });
  if (!hasValidClinicOrigin(request.headers.get("origin"), process.env.BASE_URL)) return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Informe título, origem e conteúdo (20 a 20.000 caracteres) e confirme a revisão." }, { status: 400 });
  const key = access.user.id;
  if (publishing.has(key) || Date.now() - (lastPublish.get(key) || 0) < 5000) return NextResponse.json({ error: "Aguarde antes de publicar novamente." }, { status: 429 });
  publishing.add(key);
  try {
    clinicId();
    const parts = splitDocument(body.data.content);
    const vectors = await embed(parts.map(part => `${body.data.title}\n${part}`));
    const result = await rpc("ai_publish_document", { p_clinic: clinicId(), p_document: body.data.id, p_expected: body.data.expectedVersion, p_title: body.data.title, p_content: body.data.content, p_source: body.data.source, p_actor: access.user.id, p_chunks: parts.map((content, i) => ({ content, embedding: JSON.stringify(vectors[i]) })) });
    lastPublish.set(key, Date.now());
    return NextResponse.json(result);
  } catch (error) { return failure(error); }
  finally { publishing.delete(key); }
}
export async function DELETE(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const access = await resolveKnowledgeActor();
  if (!access.allowed) return NextResponse.json({ error: access.status === 401 ? "Entre no dashboard." : "Não foi possível validar sua autorização." }, { status: access.status });
  if (!canManageKnowledge(access.user)) return NextResponse.json({ error: "Somente o administrador pode desativar conteúdo." }, { status: 403 });
  if (!hasValidClinicOrigin(request.headers.get("origin"), process.env.BASE_URL)) return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  const id = request.nextUrl.searchParams.get("id");
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
  try { await store(`ai_documents?${scope({ id: `eq.${id}` })}`, { method: "PATCH", body: JSON.stringify({ active: false, updated_at: new Date().toISOString() }) }); return NextResponse.json({ ok: true }); }
  catch (error) { return failure(error); }
}
