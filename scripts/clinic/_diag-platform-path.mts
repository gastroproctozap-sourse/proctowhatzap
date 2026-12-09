import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { listConversations, getConversation } = await import("../../src/lib/supabase/conversations.ts");

const OWNER = "cmw97hhtv0000v0kt3t3on4sr";
const convs = await listConversations(OWNER);
console.log("=== conversas do owner ===");
for (const c of convs) console.log(c.id, "|", c.title, "|", c.updated_at);

for (const c of convs.slice(0, 10)) {
  const saved = await getConversation(OWNER, c.id).catch(() => null);
  if (!saved) continue;
  const today = saved.messages.filter(m => (m.created_at || "") >= "2026-12-04");
  if (!today.length) continue;
  console.log(`\n===== conv ${c.id} "${c.title}" — msgs hoje (${today.length}) =====`);
  for (const m of today.slice(0, 50)) {
    console.log((m.created_at || "").slice(0, 19), "|", m.role, "|", (m.content || "").slice(0, 180).replace(/\n/g, " ⏎ "));
  }
}
