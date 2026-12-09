import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { store } from "../../src/lib/supabase/store";

async function main() {
  const convs = await store<any[]>("ai_conversations?select=id,version,updated_at&order=updated_at.desc&limit=3");
  for (const c of convs ?? []) {
    const msgs = await store<any[]>(`ai_messages?conversation_id=eq.${c.id}&select=role,created_at&order=position.desc&limit=3`);
    console.log(JSON.stringify({ id: c.id, version: c.version, updated: c.updated_at, lastMsgs: msgs }));
  }
  console.log("NOW", new Date().toISOString());
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
