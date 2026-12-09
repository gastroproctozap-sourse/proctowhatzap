import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  const ids = ["4b053bf8-c8d5-4562-8444-a48b88f792ad", "474e798b-65c9-473d-a1a8-a9f051efc9e6", "e985a342-6cdc-483d-8ad4-a6f9cf24d9d4"];
  const reqs = await q(`clinic_appointment_requests?select=*&id=in.(${ids.join(",")})`);
  for (const r of reqs as Array<Record<string, unknown>>) {
    const pat = await q(`clinic_patients?select=id,full_name,phone,source&id=eq.${r.patient_id}`);
    console.log(JSON.stringify({ id: r.id, status: r.status, created_at: r.created_at, professional_id: r.professional_id, specialty_id: r.specialty_id, procedure_id: r.procedure_id, slot_id: r.slot_id, patient: pat[0] }, null, 1));
  }
}
main();
