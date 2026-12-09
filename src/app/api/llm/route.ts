import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getLiveSessionUser } from "@/lib/live-session-user";
import { conversationSchema } from "@/lib/llm/contracts";
import { generateClinicReply, getLlmStatus, LlmError } from "@/lib/llm/service";
import { StoreError, storeConfigured } from "@/lib/supabase/store";
import { attend } from "@/lib/llm/attend";

import { z } from "zod";

import { appointmentIntent, protectedContext } from "@/lib/clinic/identification";
import { isControlledTestMode } from "@/lib/runtime-mode";
import { hasValidClinicOrigin } from "@/lib/clinic/authorization";



export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const inFlight = new Set<string>();
const windows = new Map<string, { start: number; count: number }>();
const headers = { "Cache-Control": "no-store" };

export async function GET() {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503, headers });
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Entre no dashboard para testar a IA." }, { status: 401, headers });
  if (!(await getLiveSessionUser(session.user.id))) return NextResponse.json({ error: "Entre no dashboard para testar a IA." }, { status: 401, headers });
  return NextResponse.json(getLlmStatus(), { headers });
}

export async function POST(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503, headers });
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Entre no dashboard para testar a IA." }, { status: 401, headers });
  if (!(await getLiveSessionUser(session.user.id))) return NextResponse.json({ error: "Entre no dashboard para testar a IA." }, { status: 401, headers });
  if (!hasValidClinicOrigin(request.headers.get("origin"), process.env.BASE_URL)) return NextResponse.json({ error: "Origem inválida." }, { status: 403, headers });
  if (Number(request.headers.get("content-length") || 0) > 200000) return NextResponse.json({ error: "Conversa muito longa." }, { status: 413, headers });
  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400, headers }); }
  const savedInput = z.object({ conversationId: z.uuid(), requestId: z.uuid(), message: z.string().trim().min(1).max(4000) }).strict().safeParse(body);
  const input = conversationSchema.safeParse(body);
  if (storeConfigured() ? !savedInput.success : !input.success) return NextResponse.json({ error: "Mensagem inválida. Atualize a página e tente novamente." }, { status: 400, headers });
  if (JSON.stringify(body).includes("demo-identification-v1:")) return NextResponse.json({ error: "Conteúdo de controle não permitido." }, { status: 400, headers });
  const userId = session.user.id;
  const now = Date.now();
  for (const [key, entry] of windows) if (now - entry.start >= 60000) windows.delete(key);
  const window = windows.get(userId) || { start: now, count: 0 };
  if (window.count >= 10 || inFlight.has(userId)) return NextResponse.json({ error: "Aguarde a resposta atual ou tente novamente em um minuto." }, { status: 429, headers });
  if (!getLlmStatus().configured) return NextResponse.json({ error: "Serviço de IA ainda não configurado. Consulte a configuração desta etapa." }, { status: 503, headers });
  windows.set(userId, { ...window, count: window.count + 1 });
  inFlight.add(userId);
  try {
    if (storeConfigured() && savedInput.success) {
      const { conversationId, requestId, message } = savedInput.data;
      return NextResponse.json(await attend({ ownerId: userId, conversationId, requestId, message }), { headers });
    }
    if (!input.success) return NextResponse.json({ error: "Conversa inválida." }, { status: 400, headers });
    if (input.data.messages.some(m => m.role === "user" && appointmentIntent(m.content))) return NextResponse.json({ error: "O fluxo de identificação exige o histórico autenticado configurado. Não foi consultado nem associado um cadastro." }, { status: 503, headers });
    return NextResponse.json(await generateClinicReply(protectedContext(input.data.messages)), { headers });
  }
  catch (error) { return NextResponse.json({ error: error instanceof LlmError || error instanceof StoreError ? error.message : "Não foi possível responder." }, { status: error instanceof LlmError || error instanceof StoreError ? error.status : 500, headers }); }
  finally { inFlight.delete(userId); }
}
