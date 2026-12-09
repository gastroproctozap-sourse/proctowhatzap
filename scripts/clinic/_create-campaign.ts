import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };
async function main() {
  const body = {
    clinic_id: "whatzap-demo",
    kind: "CONSULTA",
    name: "Campanha consulta",
    mode: "MANUAL",
    enabled: true,
    session_id: "fh8uql",
    config: {},
    created_by: "devin",
  };
  const r = await fetch(`${BASE}/rest/v1/clinic_campaigns?on_conflict=clinic_id,kind`, {
    method: "POST",
    headers: { ...H, Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify(body),
  });
  console.log(r.status, JSON.stringify(await r.json()).slice(0, 600));
}
main();
