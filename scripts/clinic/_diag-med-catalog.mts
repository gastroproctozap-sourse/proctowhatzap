import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const C = process.env.CLINIC_TENANT_ID!;

async function get(p: string) {
  const r = await fetch(`${BASE}/rest/v1/${p}`, { headers: H });
  return r.json();
}

async function main() {
  const med = await get(`clinic_catalog_items?clinic_id=eq.${C}&kind=eq.PROFESSIONAL&source_id=in.(MED:4,MED:5,MED:9)&select=id,name,source_id,active`);
  console.log("catalog MED:4/5/9:", JSON.stringify(med, null, 1));

  const slots = await get(`clinic_slots?clinic_id=eq.${C}&source=eq.XCLINIC&source_slot_key=like.XSQL:17:*&select=id,source_slot_key,professional_id,status,starts_at&order=starts_at&limit=10`);
  for (const s of slots) console.log(s.source_slot_key, s.status, "prof=", s.professional_id);

  // slots futuros AVAILABLE com prof null por livro
  const all = await get(`clinic_slots?clinic_id=eq.${C}&source=eq.XCLINIC&status=eq.AVAILABLE&starts_at=gte.${new Date().toISOString()}&select=id,source_slot_key,professional_id&limit=3000`);
  const byLivro = new Map<string, { null: number; set: number }>();
  for (const s of all) {
    const livro = s.source_slot_key.split(":")[1];
    const g = byLivro.get(livro) ?? { null: 0, set: 0 };
    if (s.professional_id) g.set++; else g.null++;
    byLivro.set(livro, g);
  }
  for (const [l, g] of byLivro) console.log(`livro ${l}: com_prof=${g.set} sem_prof=${g.null}`);
}
main().catch(e => { console.error(e); process.exit(1); });
