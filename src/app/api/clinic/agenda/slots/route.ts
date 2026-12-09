import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { agendaStoreConfigured, listMirrorSlots, listSlotsBySource } from "@/lib/clinic/agenda-store";
import { listClassifications, effectiveSlotKind, createUnifiedSlotContext, listScheduleRules, type ScheduleRule } from "@/lib/clinic/slot-agenda";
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 92;

// Slots do espelho em um período — base da visualização "agenda gerada"
// do mirror (regras semanais materializadas por dia).
export async function GET(request: NextRequest) {
  const access = await clinicActor();
  if (isResponse(access)) return access;
  try {
    const q = request.nextUrl.searchParams;
    const from = q.get("from")?.trim() ?? "";
    const to = q.get("to")?.trim() ?? "";
    if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
      return NextResponse.json({ error: "Informe from e to no formato YYYY-MM-DD." }, { status: 400 });
    }
    if (from > to) {
      return NextResponse.json({ error: "A data inicial deve ser anterior à final." }, { status: 400 });
    }
    const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;
    if (days > MAX_RANGE_DAYS) {
      return NextResponse.json({ error: `Período máximo de ${MAX_RANGE_DAYS} dias.` }, { status: 400 });
    }
    const professionalId = q.get("professional_id")?.trim() || null;
    const status = q.get("status")?.trim() || "";
    const source = q.get("source")?.trim() || "";
    const limit = Math.min(Math.max(Number(q.get("limit")) || 500, 1), 2000);

    // Com filtro de origem a consulta vai direto à tabela (listSlotsBySource)
    // — a RPC clinic_list_slots não filtra source e tem cap rígido de 200,
    // o que faminto os slots classificados quando XCLINIC domina o volume.
    let filtered;
    if (source) {
      const pages: Awaited<ReturnType<typeof listSlotsBySource>> = [];
      for (let offset = 0; pages.length < limit; offset += 1000) {
        const page = await listSlotsBySource({
          source,
          status: status || undefined,
          from: new Date(`${from}T00:00:00-03:00`).toISOString(),
          to: new Date(`${to}T23:59:59.999-03:00`).toISOString(),
          professionalId: professionalId ?? undefined,
          limit: 1000,
          offset,
        });
        pages.push(...page);
        if (page.length < 1000) break;
      }
      filtered = pages.slice(0, limit);
    } else {
      const slots = await listMirrorSlots({
        from: new Date(`${from}T00:00:00-03:00`).toISOString(),
        to: new Date(`${to}T23:59:59.999-03:00`).toISOString(),
        status: status || "",
        limit,
      });
      filtered = professionalId ? slots.filter(s => s.professional_id === professionalId) : slots;
    }
    const [classifications, rules] = await Promise.all([
      listClassifications(filtered.map(s => s.id)).catch(() => new Map()),
      listScheduleRules({ activeOnly: true }).catch(() => [] as ScheduleRule[]),
    ]);
    const unifiedCtx = createUnifiedSlotContext(rules, filtered);
    const enriched = filtered.map(s => {
      const classification = classifications.get(s.id) ?? null;
      // Slots reais XCLINIC resolvem a classe efetiva pelo motor
      // unificado (override pontual > regra greedy > nenhum); demais
      // fontes mantêm o comportamento legado (override > serviço).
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
        };
      }
      return { ...s, classification, effective_kind: effectiveSlotKind(s, classification) };
    });
    return NextResponse.json({ slots: enriched }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível consultar os horários." },
      { status },
    );
  }
}
