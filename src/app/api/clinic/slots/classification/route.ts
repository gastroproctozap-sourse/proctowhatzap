import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { findAppUserById } from "@/lib/users-store";
import { authorizeClinicActor } from "@/lib/clinic/authorization";
import { agendaStoreConfigured } from "@/lib/clinic/agenda-store";
import { classifySlot, clearSlotClassification, classifySlotsBulk, SLOT_KINDS, type SlotKind } from "@/lib/clinic/slot-agenda";
import { StoreError } from "@/lib/supabase/store";
import { isControlledTestMode } from "@/lib/runtime-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function clinicActor() {
  const session = await auth();
  return authorizeClinicActor(session?.user?.id, findAppUserById);
}

export async function POST(request: NextRequest) {
  if (isControlledTestMode()) return NextResponse.json({ error: "CONTROLLED_TEST_MODE" }, { status: 503 });
  let access;
  try {
    access = await clinicActor();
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
  try {
    const body = await request.json().catch(() => ({}));
    const actorId = access.user.id;
    const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;
    const durationMinutes = body.durationMinutes == null ? null : Number(body.durationMinutes);

    // Alteração pontual em lote: um ou mais horários de uma data —
    // cada slot vira override independente; a programação padrão dos
    // demais dias não é tocada.
    if (Array.isArray(body.slotIds)) {
      const slotIds = body.slotIds.filter((x: unknown): x is string => typeof x === "string" && !!x).slice(0, 200);
      if (!slotIds.length) return NextResponse.json({ error: "slotIds vazio." }, { status: 400 });
      if (body.clear === true) {
        const failed: Array<{ slotId: string; error: string }> = [];
        let ok = 0;
        for (const slotId of slotIds) {
          try {
            await clearSlotClassification({ slotId, actorId, note });
            ok++;
          } catch (e) {
            failed.push({ slotId, error: e instanceof Error ? e.message : String(e) });
          }
        }
        return NextResponse.json({ ok, failed });
      }
      const classification = typeof body.classification === "string" ? body.classification.toUpperCase() : "";
      if (!SLOT_KINDS.includes(classification as SlotKind)) {
        return NextResponse.json({ error: "Classificação inválida." }, { status: 400 });
      }
      const result = await classifySlotsBulk({
        slotIds,
        classification: classification as SlotKind,
        procedureId: typeof body.procedureId === "string" && body.procedureId ? body.procedureId : null,
        durationMinutes,
        note,
        actorId,
      });
      return NextResponse.json(result);
    }

    const slotId = typeof body.slotId === "string" ? body.slotId : "";
    if (!slotId) return NextResponse.json({ error: "slotId é obrigatório." }, { status: 400 });

    if (body.clear === true) {
      const result = await clearSlotClassification({ slotId, actorId, note });
      return NextResponse.json(result);
    }

    const classification = typeof body.classification === "string" ? body.classification.toUpperCase() : "";
    if (!SLOT_KINDS.includes(classification as SlotKind)) {
      return NextResponse.json({ error: "Classificação inválida." }, { status: 400 });
    }
    const result = await classifySlot({
      slotId,
      classification: classification as SlotKind,
      procedureId: typeof body.procedureId === "string" && body.procedureId ? body.procedureId : null,
      durationMinutes,
      note,
      actorId,
    });
    return NextResponse.json(result);
  } catch (error) {
    const status = error instanceof StoreError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof StoreError ? error.message : "Não foi possível salvar a classificação." },
      { status },
    );
  }
}
