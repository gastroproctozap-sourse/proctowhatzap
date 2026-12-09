import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
const SINCE = new Date().toISOString();
async function q(p: string) {
  const r = await fetch(`${B}/rest/v1/${p}`, { headers: H });
  return r.json();
}
const seen = new Set<string>();
async function tick() {
  const stamp = new Date().toLocaleTimeString("pt-BR");
  try {
    const pats = await q(`clinic_patients?select=id,full_name,phone,source,identification_state,created_at&created_at=gte.${SINCE}&order=created_at.asc`);
    for (const p of pats as Array<Record<string, unknown>>) {
      const k = `pat:${p.id}`; if (seen.has(k)) continue; seen.add(k);
      console.log(`[${stamp}] PACIENTE NOVO: ${p.full_name} | tel=${p.phone} | fonte=${p.source} | id=${p.identification_state} | ${p.created_at}`);
    }
    const reqs = await q(`clinic_appointment_requests?select=id,status,patient_id,professional_id,specialty_id,slot_id,modality,created_at,updated_at&created_at=gte.${SINCE}&order=created_at.asc`);
    for (const r of reqs as Array<Record<string, unknown>>) {
      const k = `req:${r.id}`; if (seen.has(k)) continue; seen.add(k);
      console.log(`[${stamp}] SOLICITACAO: id=${String(r.id).slice(0, 8)} status=${r.status} modalidade=${r.modality} prof=${r.professional_id ? String(r.professional_id).slice(0, 8) : "-"} spec=${r.specialty_id ? String(r.specialty_id).slice(0, 8) : "-"} slot=${r.slot_id ? String(r.slot_id).slice(0, 8) : "-"}`);
    }
    const evs = await q(`clinic_attendance_results?select=id,request_id,patient_id,result,created_at&created_at=gte.${SINCE}&order=created_at.asc`);
    for (const e of evs as Array<Record<string, unknown>>) {
      const k = `ev:${e.id}`; if (seen.has(k)) continue; seen.add(k);
      console.log(`[${stamp}] EVENTO ATENDIMENTO: req=${e.request_id ? String(e.request_id).slice(0, 8) : "-"} result=${JSON.stringify(e.result)?.slice(0, 160)}`);
    }
    // mudanças de status em requests antigas (confirmação etc.)
    const upd = await q(`clinic_appointment_requests?select=id,status,updated_at&updated_at=gte.${SINCE}&order=updated_at.desc&limit=10`);
    for (const r of upd as Array<Record<string, unknown>>) {
      const k = `upd:${r.id}:${r.status}`; if (seen.has(k)) continue; seen.add(k);
      if (!seen.has(`req:${r.id}`)) console.log(`[${stamp}] REQUEST STATUS -> ${r.status} (id=${String(r.id).slice(0, 8)})`);
    }
  } catch (e) {
    console.log(`[${stamp}] erro poll: ${String(e).slice(0, 120)}`);
  }
}
console.log(`monitorando desde ${SINCE} — envie a mensagem de teste no WhatsApp`);
setInterval(tick, 10000);
void tick();
