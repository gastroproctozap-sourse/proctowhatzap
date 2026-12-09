import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function q(path: string) { const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H }); return r.json(); }
async function main() {
  console.log("== CAMPAIGNS ==", JSON.stringify(await q("clinic_campaigns?select=id,kind,mode,enabled,session_id,config"), null, 1));
  console.log("== RECIPIENTS ==", JSON.stringify(await q("clinic_campaign_recipients?select=id,campaign_id,patient_name,jid,status,response,attempts,last_error,sent_at,scheduled_for,appointment_key&order=created_at.desc&limit=10"), null, 1));
  console.log("== EVENTS ==", JSON.stringify(await q("clinic_campaign_events?select=event,payload,created_at&order=created_at.desc&limit=15"), null, 1));
}
main();
