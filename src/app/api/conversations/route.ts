import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getLiveSessionUser } from "@/lib/live-session-user";
import { getConversation, listConversations } from "@/lib/supabase/conversations";
import { storeConfigured, StoreError } from "@/lib/supabase/store";
import { z } from "zod";
import { publicIdentity, restoreIdentity, visibleContent } from "@/lib/clinic/identification";
import { clinicId } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Entre no dashboard." }, { status: 401 });
  if (!(await getLiveSessionUser(session.user.id))) return NextResponse.json({ error: "Entre no dashboard." }, { status: 401 });
  if (!storeConfigured()) return NextResponse.json({ configured: false, conversations: [] }, { headers: { "Cache-Control": "no-store" } });
  try {
    const id = request.nextUrl.searchParams.get("id");
    if (id && !z.uuid().safeParse(id).success) return NextResponse.json({ error: "Identificador inválido." }, { status: 400 });
    let result;
    if (id) {
      const saved = await getConversation(session.user.id, id);
      const identity = restoreIdentity(saved.messages, JSON.stringify([clinicId(), session.user.id, id]));
      result = { ...saved, conversation: saved.conversation ? { ...saved.conversation, title: saved.conversation.title.startsWith("demo-identification-v1:") ? "Identificação de paciente — demo" : saved.conversation.title } : null, messages: saved.messages.map(m => ({ ...m, content: visibleContent(m.content) })), identification: identity ? publicIdentity(identity) : null };
    } else result = { configured: true, conversations: (await listConversations(session.user.id)).map(c => ({ ...c, title: c.title.startsWith("demo-identification-v1:") ? "Identificação de paciente — demo" : c.title })) };
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return NextResponse.json({ error: error instanceof StoreError ? error.message : "Falha ao consultar histórico." }, { status: error instanceof StoreError ? error.status : 500 }); }
}
