import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };
async function q(path: string, init?: RequestInit) { const r = await fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: H }); return r.json(); }
async function main() {
  for (const kind of ["SPECIALTY", "PROFESSIONAL_SPECIALTY"]) {
    const rows = await q(`clinic_catalog_items?select=id,name&kind=eq.${kind}&source=eq.XCLINIC_DEMO&active=eq.true`);
    const ids = (rows as Array<{ id: string; name: string }>).map(r => r.id);
    if (!ids.length) { console.log(`${kind}: nada ativo`); continue; }
    const patched = await q(`clinic_catalog_items?id=in.(${ids.join(",")})`, { method: "PATCH", body: JSON.stringify({ active: false }) });
    console.log(`${kind}: desativados ${ids.length}`, (patched as Array<{ name: string }>).map(r => r.name));
  }
}
main();
