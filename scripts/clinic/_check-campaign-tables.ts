import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return { status: r.status, body: await r.json() }; }
async function main() {
  for (const t of ["clinic_campaigns", "clinic_campaign_recipients", "clinic_campaign_events", "clinic_slots"]) {
    const r = await q(`${t}?select=*&limit=1`);
    console.log(t, "->", r.status, r.status === 200 ? "OK" : JSON.stringify(r.body).slice(0, 120));
  }
  // requests recentes (ultimas 10)
  const reqs = await q("clinic_appointment_requests?select=id,status,specialty_id,professional_id,slot_id,created_at&order=created_at.desc&limit=10");
  console.log("recent requests:", JSON.stringify(reqs.body, null, 1).slice(0, 3000));
}
main();
