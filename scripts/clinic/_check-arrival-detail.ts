import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function q(p: string) { const r = await fetch(`${B}/rest/v1/${p}`, { headers: H }); return r.json(); }
async function main() {
  const since = "2026-12-07T17:11:00Z";
  const reqs = await q(`clinic_appointment_requests?select=*&created_at=gte.${since}&order=created_at.asc`);
  for (const r of reqs as Array<Record<string, unknown>>) {
    const pat = r.patient_id ? await q(`clinic_patients?select=id,full_name,phone,document,identification_state,source&id=eq.${r.patient_id}`) : [];
    const slot = r.slot_id ? await q(`clinic_slots?select=id,starts_at,ends_at,status,source,professional_id,specialty_id,service&id=eq.${r.slot_id}`) : [];
    const prof = r.professional_id ? await q(`clinic_catalog_items?select=name&id=eq.${r.professional_id}`) : [];
    console.log("=== REQUEST ===");
    console.log(JSON.stringify({ ...r, patient: pat[0] ?? null, slot: slot[0] ?? null, professional: prof[0] ?? null }, null, 1));
  }
  const evs = await q(`clinic_attendance_results?select=id,request_id,patient_id,conversation_id,menu_option,modality,consultation_type,specialty_id,professional_id,requested_slot_id,result,human_handoff,created_at&created_at=gte.${since}&order=created_at.asc`);
  for (const e of evs as Array<Record<string, unknown>>) {
    console.log("=== EVENT ===", JSON.stringify(e));
  }
  const pats = await q(`clinic_patients?select=id,full_name,phone,document,identification_state,source,created_at&created_at=gte.${since}&order=created_at.asc`);
  for (const p of pats as Array<Record<string, unknown>>) console.log("=== PATIENT ===", JSON.stringify(p));
}
main();
