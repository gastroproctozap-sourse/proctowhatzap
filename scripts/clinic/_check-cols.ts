import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function main() {
  const appt = await fetch(`${BASE}/rest/v1/clinic_appointments?select=*&limit=1`, { headers: H }).then(r => r.json());
  console.log("APPT cols:", Object.keys(appt[0] ?? {}).join(","));
  const slot = await fetch(`${BASE}/rest/v1/clinic_slots?select=*&limit=1`, { headers: H }).then(r => r.json());
  console.log("SLOT cols:", Object.keys(slot[0] ?? {}).join(","));
}
main();
