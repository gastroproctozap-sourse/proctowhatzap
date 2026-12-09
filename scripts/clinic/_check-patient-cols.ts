import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return { status: r.status, body: await r.json() }; }
async function main() {
  // testa o select exato usado por listConfirmedRequests
  const r = await q("clinic_appointment_requests?status=eq.CONFIRMED&select=id,patient_id,slot_id,attendance_context,patient:clinic_patients(id,full_name,phone,phone_digits,document,campaign_opt_out),slot:clinic_slots(id,starts_at,ends_at,service,status,source,professional_id,specialty_id)&order=created_at.desc&limit=500");
  console.log("requests select ->", r.status, JSON.stringify(r.body).slice(0, 400));
  // slot da request a3e62393
  const s = await q("clinic_slots?id=eq.517dc8be-9704-4299-9e5c-a3572b2b488a&select=id,starts_at,status,source,service,professional_id,specialty_id");
  console.log("slot ->", JSON.stringify(s.body));
  const p = await q("clinic_patients?id=eq.874804c7-aa9c-4b0e-80e9-7353616dedb8&select=id,full_name,phone,phone_digits,document,campaign_opt_out");
  console.log("patient ->", JSON.stringify(p.body));
}
main();
