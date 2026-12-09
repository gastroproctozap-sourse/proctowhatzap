import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function main() {
  const r = await fetch(`${B}/rest/v1/ai_document_versions?select=document_id,version,title,content&order=created_at.desc&limit=100`, { headers: H });
  const vers = await r.json();
  if (!Array.isArray(vers)) { console.log(JSON.stringify(vers).slice(0, 300)); return; }
  for (const d of vers) {
    const c = String(d.content ?? "");
    if (/endere|localiz|rua|av\.|salvador|belem|ananindeua|procto/i.test(c + String(d.title))) {
      const lines = c.split("\n").filter(l => /endere|localiz|rua|av\.|salvador|belem|ananindeua|procto|horário|funcionamento/i.test(l));
      console.log(`--- ${d.title} (doc ${String(d.document_id).slice(0,8)} v${d.version})`);
      for (const l of lines.slice(0, 8)) console.log("   ", l.slice(0, 160));
    }
  }
}
main();
