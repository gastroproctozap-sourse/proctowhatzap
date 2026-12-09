import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}`, "Content-Type": "application/json", Prefer: "return=representation" };
const CID = "8769c757-b08a-4ae8-8908-9cdb050f665b";
async function main() {
  const get = await fetch(`${B}/rest/v1/ai_conversations?select=*&id=eq.${CID}`, { headers: H });
  const rows = await get.json();
  console.log("conv:", JSON.stringify(rows).slice(0, 500));
  if (Array.isArray(rows) && rows.length) {
    const del = await fetch(`${B}/rest/v1/ai_conversations?id=eq.${CID}`, { method: "DELETE", headers: H });
    console.log("delete:", del.status, JSON.stringify(await del.json().catch(() => null)).slice(0, 300));
  }
  // confirma mensagens restantes
  const chk = await fetch(`${B}/rest/v1/ai_messages?conversation_id=eq.${CID}&select=id&limit=5`, { headers: H });
  console.log("msgs restantes:", JSON.stringify(await chk.json()).slice(0, 200));
}
main();
