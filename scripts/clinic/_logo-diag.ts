import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { store } from "../../src/lib/supabase/store";

async function main() {
  const convs = await store<any[]>("ai_conversations?select=id,owner_id,title,version,updated_at&order=updated_at.desc&limit=10");
  for (const c of convs ?? []) {
    const msgs = await store<any[]>(`ai_messages?conversation_id=eq.${c.id}&select=role,position,created_at&order=position.asc&limit=400`);
    console.log(JSON.stringify({
      id: c.id, owner: c.owner_id, version: c.version, updated: c.updated_at,
      msgCount: msgs?.length,
      first: msgs?.[0]?.created_at,
      last: msgs?.[msgs.length - 1]?.created_at,
    }));
  }
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
