import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function q(p: string) { const r = await fetch(`${B}/rest/v1/${p}`, { headers: H }); return r.json(); }
async function main() {
  const cid = "8769c757-b08a-4ae8-8908-9cdb050f665b";
  for (const t of ["ai_messages", "conversation_messages", "messages"]) {
    const rows = await q(`${t}?conversation_id=eq.${cid}&order=created_at.desc&limit=30`);
    if (Array.isArray(rows) && rows.length) {
      console.log(`=== ${t} ===`);
      for (const m of rows as Array<Record<string, unknown>>) {
        console.log(m.created_at, m.role, "|", String(m.content ?? "").slice(0, 220).replace(/\n/g, " ⏎ "));
      }
      return;
    }
    console.log(t, "->", JSON.stringify(rows).slice(0, 200));
  }
}
main();
