import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function main() {
  for (const t of ["knowledge_documents", "knowledge", "clinic_knowledge"]) {
    const r = await fetch(`${B}/rest/v1/${t}?select=*&limit=20`, { headers: H });
    const j = await r.json();
    if (Array.isArray(j)) {
      console.log(`== ${t} (${j.length}) ==`);
      for (const d of j.slice(0, 10)) {
        const txt = JSON.stringify(d);
        if (/endere|localiz|rua|av\.|procto/i.test(txt)) console.log(txt.slice(0, 400));
      }
    } else console.log(t, JSON.stringify(j).slice(0, 120));
  }
}
main();
