import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };

async function get(path: string) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: H });
  return r.json();
}

async function main() {
  // Todos os slots XCLINIC futuros (paginado)
  const slots: any[] = [];
  for (let off = 0; off < 20000; off += 1000) {
    const page = await get(`clinic_slots?source=eq.XCLINIC&starts_at=gte.${new Date().toISOString()}&select=id,source_slot_key,professional_id,status,starts_at&order=starts_at&limit=1000&offset=${off}`);
    slots.push(...page);
    if (page.length < 1000) break;
  }
  console.log(`total futuros: ${slots.length}`);
  // Agrupa por livro (XSQL:{livro}:...) × professional_id
  const groups = new Map<string, { n: number; profName: string }>();
  const profIds = [...new Set(slots.map(s => s.professional_id).filter(Boolean))] as string[];
  const profs = profIds.length
    ? await get(`clinic_catalog_items?id=in.(${profIds.join(",")})&select=id,name,source_id`)
    : [];
  const profName = new Map(profs.map((p: any) => [p.id, `${p.name} [${p.source_id}]`]));
  for (const s of slots) {
    const livro = s.source_slot_key?.split(":")[1] ?? "?";
    const key = `${livro} → ${s.professional_id ? profName.get(s.professional_id) ?? s.professional_id : "NULL"}`;
    const g = groups.get(key) ?? { n: 0, profName: key };
    g.n++;
    groups.set(key, g);
  }
  for (const [k, g] of [...groups.entries()].sort()) console.log(`${g.n}\t${k}`);

  // Amostra de source_slot_key por livro
  const seen = new Set<string>();
  for (const s of slots) {
    const livro = s.source_slot_key?.split(":")[1];
    if (livro && !seen.has(livro)) { seen.add(livro); console.log("ex:", s.source_slot_key, s.status); }
  }
}
main().catch(e => { console.error(e); process.exit(1); });
