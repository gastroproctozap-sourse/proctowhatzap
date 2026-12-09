import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json", Prefer: "return=representation" };
const CID = "8769c757-b08a-4ae8-8908-9cdb050f665b";
async function q(p: string, method = "GET") { const r = await fetch(`${B}/rest/v1/${p}`, { method, headers: H }); return { status: r.status, body: await r.json().catch(() => null) }; }
async function main() {
  for (const t of ["ai_messages", "ai_conversations", "conversations"]) {
    const before = await q(`${t}?conversation_id=eq.${CID}&select=id&limit=5`);
    const n = Array.isArray(before.body) ? before.body.length : "?";
    const del = await q(`${t}?conversation_id=eq.${CID}`, "DELETE");
    console.log(`${t}: amostra=${n} delete=${del.status} removidos=${Array.isArray(del.body) ? del.body.length : JSON.stringify(del.body).slice(0, 120)}`);
  }
}
main();
