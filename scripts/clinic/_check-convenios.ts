import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function main() {
  const r = await fetch(`${BASE}/rest/v1/clinic_catalog_items?kind=eq.CONVENIO&select=id,name,source_id,active`, { headers: H });
  const rows = await r.json();
  console.log(JSON.stringify(rows, null, 2));
}
main();
