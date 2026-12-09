import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function q(p: string) { const r = await fetch(`${B}/rest/v1/${p}`, { headers: H }); return r.json(); }
async function main() {
  const appts = await q(`clinic_appointments?select=*&order=created_at.desc&limit=10`);
  for (const a of appts as Array<Record<string, unknown>>) {
    const pat = a.patient_id ? await q(`clinic_patients?select=full_name,document,identification_state,source,phone&id=eq.${a.patient_id}`) : [];
    const slot = a.slot_id ? await q(`clinic_slots?select=starts_at,status&id=eq.${a.slot_id}`) : [];
    console.log("=== APPT ===", JSON.stringify({ ...a, patient: pat[0] ?? null, slot: slot[0] ?? null }));
  }
  const req = await q(`clinic_appointment_requests?select=id,status,patient_id,slot_id,updated_at&id=eq.d451a70a-b41a-418f-8e69-d91cb8afb175`);
  console.log("=== REQUEST NOW ===", JSON.stringify(req));
  const conf = await q(`clinic_attendance_results?select=request_id,result,payload,created_at&request_id=eq.d451a70a-b41a-418f-8e69-d91cb8afb175&order=created_at.asc`);
  for (const e of conf as Array<Record<string, unknown>>) console.log("=== CONF EVENT ===", JSON.stringify(e));
}
main();
