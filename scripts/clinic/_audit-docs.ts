import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { rpc, clinicId } from "../../src/lib/supabase/store";

async function main() {
  const docs = await rpc<any[]>("ai_list_documents", { p_clinic: clinicId() });
  for (const d of docs) {
    const status = d.active ? "ATIVO " : "INATIVO";
    const ver = d.current_version ?? d.version;
    const src = String(d.source || "").slice(0, 40);
    console.log(status + " v" + ver + " [" + d.id + "] " + d.title + " (" + src + ")");
  }
  console.log("TOTAL " + docs.length);
}
main().catch(e => { console.log("ERR " + e.message); });
