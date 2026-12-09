import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  // protocolo A3E62393 -> request id começa com a3e62393
  const reqs = await q("clinic_appointment_requests?select=id,status,patient_id,slot_id,attendance_context,specialty_id,professional_id,modality,created_at,updated_at&id=ilike.a3e62393-*");
  console.log("== REQUESTS a3e62393 ==", JSON.stringify(reqs, null, 1));
  // campanhas
  console.log("== CAMPAIGNS ==", JSON.stringify(await q("clinic_campaigns?select=id,kind,mode,enabled,session_id,config&order=created_at.desc"), null, 1));
}
main();
