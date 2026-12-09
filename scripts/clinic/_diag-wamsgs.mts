import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { getConversation } = await import("../../src/lib/supabase/conversations.ts");

const convId = "8769c757-b08a-4ae8-8908-9cdb050f665b";
const saved = await getConversation("cmw97hhtv0000v0kt3t3on4sr", convId);
console.log("version:", saved.conversation?.version, "msgs:", saved.messages.length);
for (const m of saved.messages.slice(-14)) {
  console.log((m.created_at || "").slice(0, 19), "|", m.role, "|", (m.content || "").slice(0, 130).replace(/\n/g, " "));
}
