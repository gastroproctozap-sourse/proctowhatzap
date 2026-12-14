import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { rpc, clinicId } from "../../src/lib/supabase/store";

type Doc = { id: string; current_version: number; active: boolean; title: string; content: string; source: string };

async function main() {
  const docs = await rpc<Doc[]>("ai_list_documents", { p_clinic: clinicId() });
  console.log(`TOTAL: ${docs.length} documentos\n`);
  for (const d of docs) {
    console.log(`=== ${d.id} | v${d.current_version} | active=${d.active} | ${d.title}`);
    console.log(`    source: ${d.source} | chars: ${d.content.length}`);
    console.log(`    preview: ${d.content.slice(0, 160).replace(/\n/g, " ")}`);
  }
}
main().catch(e => { console.error("ERRO:", e); process.exit(1); });
