import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { rpc, clinicId } from "../../src/lib/supabase/store";

type Doc = { id: string; title: string; content: string };

async function main() {
  const docs = await rpc<Doc[]>("ai_list_documents", { p_clinic: clinicId() });
  for (const d of docs) {
    console.log(`\n########## ${d.title} ##########`);
    console.log(d.content);
  }
}
main().catch(e => { console.error("ERRO:", e); process.exit(1); });
