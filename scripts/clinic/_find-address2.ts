import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const B = process.env.SUPABASE_URL!;
const K = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: K, Authorization: `Bearer ${K}` };
async function main() {
  for (const [t, sel] of [["ai_documents", "*"], ["ai_document_versions", "*"]] as const) {
    const r = await fetch(`${B}/rest/v1/${t}?select=${sel}&limit=3`, { headers: H });
    const j = await r.json();
    console.log(`== ${t} ==`, JSON.stringify(j).slice(0, 800));
  }
}
main();
