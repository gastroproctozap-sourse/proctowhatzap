import { NextRequest, NextResponse } from "next/server";
import { store, scope } from "@/lib/supabase/store";
import { agendaStoreConfigured } from "@/lib/clinic/agenda-store";
import { campaignActor, isResponse } from "../campaigns/_auth";
import { whatsappJidFromDigits } from "@/lib/clinic/phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_CHUNK = 100;

// Janela America/Sao_Paulo (UTC-3 fixo) — mesmo critério do mirror.
function dayWindow(d: string) {
  return {
    from: new Date(`${d}T00:00:00-03:00`).toISOString(),
    to: new Date(`${d}T23:59:59.999-03:00`).toISOString(),
  };
}

async function fetchByIds<T>(table: string, ids: string[], select: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const rows = await store<T[]>(
      `${table}?${scope({ id: `in.(${chunk.join(",")})`, select })}`,
      { method: "GET" },
    );
    out.push(...rows);
  }
  return out;
}

function patientPhoneDigits(p: Record<string, unknown> | null | undefined): string | null {
  const raw = (p?.phone_digits ?? p?.phone) as string | null | undefined;
  const d = (raw ?? "").replace(/\D/g, "");
  return d.length >= 10 && d.length <= 13 ? d : null;
}

type SlotRow = {
  id: string;
  service: string | null;
  starts_at: string;
  professional_id: string | null;
};

type AudienceItem = {
  key: string;
  patientName: string | null;
  phoneDigits: string | null;
  jid: string | null;
  scheduledFor: string | null;
  serviceLabel: string | null;
  professionalId: string | null;
  professionalName: string | null;
  source: "XCLINIC" | "WA_AKG";
  appointments: number;
};

// GET /api/clinic/broadcast-audience?from=YYYY-MM-DD&to=YYYY-MM-DD
// Lista pacientes com agendamento na agenda da clínica no período —
// base para seleção manual de destinatários da Transmissão avulsa.
export async function GET(request: NextRequest) {
  const access = await campaignActor();
  if (isResponse(access)) return access;
  if (!agendaStoreConfigured()) {
    return NextResponse.json({ error: "Base operacional Supabase não configurada neste ambiente." }, { status: 503 });
  }

  const query = request.nextUrl.searchParams;
  const fromParam = query.get("from")?.trim() || "";
  const toParam = query.get("to")?.trim() || "";
  if (!DATE_RE.test(fromParam) || !DATE_RE.test(toParam) || fromParam > toParam) {
    return NextResponse.json({ error: "Informe o período (from/to) no formato AAAA-MM-DD." }, { status: 400 });
  }

  const win = {
    from: dayWindow(fromParam).from,
    to: dayWindow(toParam).to,
  };

  // Slots do período — qualquer status exceto CANCELLED (horário
  // cancelado não deve gerar aviso). Status do agendamento/pedido é
  // quem define se o paciente está na agenda.
  const slots = await store<SlotRow[]>(
    `clinic_slots?${scope({
      select: "id,service,starts_at,professional_id",
      order: "starts_at.asc",
      limit: "1000",
    })}&starts_at=gte.${win.from}&starts_at=lte.${win.to}&status=neq.CANCELLED`,
    { method: "GET" },
  ).catch(() => [] as SlotRow[]);

  const slotById = new Map(slots.map(s => [s.id, s]));
  const professionalIds = [...new Set(slots.map(s => s.professional_id).filter((x): x is string => !!x))];
  const catalogRows = professionalIds.length
    ? await fetchByIds<{ id: string; name: string }>("clinic_catalog_items", professionalIds, "id,name")
    : [];
  const profName = new Map(catalogRows.map(c => [c.id, c.name]));

  const items: AudienceItem[] = [];
  const seenPhones = new Map<string, AudienceItem>();
  const officialPairs = new Set<string>(); // patient_id|slot_id já cobertos por agendamento oficial

  const push = (item: AudienceItem) => {
    const phone = item.phoneDigits;
    if (!phone) return;
    const existing = seenPhones.get(phone);
    if (existing) {
      existing.appointments += 1;
      if (item.scheduledFor && (!existing.scheduledFor || Date.parse(item.scheduledFor) < Date.parse(existing.scheduledFor))) {
        existing.scheduledFor = item.scheduledFor;
      }
      return;
    }
    seenPhones.set(phone, item);
    items.push(item);
  };

  if (slotById.size) {
    const slotIds = [...slotById.keys()];
    // Agendamentos oficiais confirmados (espelho XClinic).
    for (let i = 0; i < slotIds.length; i += ID_CHUNK) {
      const chunk = slotIds.slice(i, i + ID_CHUNK);
      const appointments = await store<Array<Record<string, unknown>>>(
        `clinic_appointments?${scope({
          slot_id: `in.(${chunk.join(",")})`,
          status: "eq.CONFIRMED",
          select: "id,patient_id,slot_id,patient:clinic_patients(id,full_name,phone,phone_digits)",
        })}`,
        { method: "GET" },
      ).catch(() => [] as Array<Record<string, unknown>>);
      for (const a of appointments) {
        const patient = a.patient as Record<string, unknown> | null;
        const slot = slotById.get(String(a.slot_id));
        const phone = patientPhoneDigits(patient);
        push({
          key: `appt:${String(a.id)}`,
          patientName: (patient?.full_name as string | null) ?? null,
          phoneDigits: phone,
          jid: whatsappJidFromDigits(phone),
          scheduledFor: slot?.starts_at ?? null,
          serviceLabel: slot?.service ?? null,
          professionalId: slot?.professional_id ?? null,
          professionalName: slot?.professional_id ? profName.get(slot.professional_id) ?? null : null,
          source: "XCLINIC",
          appointments: 1,
        });
        const patientId = (patient?.id as string | null) ?? (a.patient_id as string | null);
        const slotId = String(a.slot_id ?? "") || null;
        if (patientId && slotId) officialPairs.add(`${patientId}|${slotId}`);
      }
    }

    // Solicitações WhatsApp na agenda (pendentes, sincronizando ou já confirmadas).
    for (let i = 0; i < slotIds.length; i += ID_CHUNK) {
      const chunk = slotIds.slice(i, i + ID_CHUNK);
      const requests = await store<Array<Record<string, unknown>>>(
        `clinic_appointment_requests?${scope({
          slot_id: `in.(${chunk.join(",")})`,
          status: "in.(PENDING,PENDING_SYNC,CONFIRMED)",
          select: "id,patient_id,slot_id,professional_id,status,attendance_context,patient:clinic_patients(id,full_name,phone,phone_digits)",
        })}`,
        { method: "GET" },
      ).catch(() => [] as Array<Record<string, unknown>>);
      for (const r of requests) {
        const patient = r.patient as Record<string, unknown> | null;
        const slot = slotById.get(String(r.slot_id));
        const patientId = (patient?.id as string | null) ?? (r.patient_id as string | null);
        const slotId = String(r.slot_id ?? "") || null;
        if (patientId && slotId && officialPairs.has(`${patientId}|${slotId}`)) continue;
        const ctx = (r.attendance_context ?? {}) as Record<string, unknown>;
        const phone = patientPhoneDigits(patient);
        const profId = slot?.professional_id ?? (r.professional_id as string | null) ?? null;
        push({
          key: `req:${String(r.id)}`,
          patientName: (patient?.full_name as string | null) ?? null,
          phoneDigits: phone,
          jid: whatsappJidFromDigits(phone),
          scheduledFor: slot?.starts_at ?? null,
          serviceLabel:
            (typeof ctx.examName === "string" && ctx.examName) ||
            (typeof ctx.specialtyQuery === "string" && ctx.specialtyQuery) ||
            (typeof ctx.procedureName === "string" && ctx.procedureName) ||
            slot?.service ||
            null,
          professionalId: profId,
          professionalName: profId ? profName.get(profId) ?? null : null,
          source: "WA_AKG",
          appointments: 1,
        });
      }
    }
  }

  items.sort((a, b) => (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? ""));

  const professionals = professionalIds
    .map(id => ({ id, name: profName.get(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return NextResponse.json({ from: fromParam, to: toParam, professionals, items });
}
