import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { store, rpc, clinicId } from "../../src/lib/supabase/store";

type Doc = { id: string; current_version: number; title: string };
type Chunk = { document_id: string; version: number; position: number; content: string; embedding: string };

async function main() {
  const docs = await rpc<Doc[]>("ai_list_documents", { p_clinic: clinicId() });
  const active = docs.filter(d => d.active !== false);
  const ids = active.map(d => d.id).join(",");
  const chunks = await store<Chunk[]>(
    `ai_chunks?document_id=in.(${ids})&select=document_id,version,position,content,embedding&limit=2000`,
    { method: "GET" },
  );
  const current = new Map(active.map(d => [`${d.id}:${d.current_version}`, d]));
  const valid = chunks.filter(c => current.has(`${c.document_id}:${c.version}`));
  console.log(`docs=${active.length} chunks_total=${chunks.length} chunks_current=${valid.length}`);
  const emb = valid[0]?.embedding;
  console.log(`embedding type: ${typeof emb} len=${typeof emb === "string" ? emb.length : "-"}`);
  console.log(`embedding head: ${String(emb).slice(0, 80)}`);
  console.log(`content head: ${valid[0]?.content.slice(0, 80)}`);
}
main().catch(e => { console.error("ERRO:", e); process.exit(1); });
