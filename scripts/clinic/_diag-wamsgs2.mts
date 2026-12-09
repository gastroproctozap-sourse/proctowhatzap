import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { getConversation } = await import("../../src/lib/supabase/conversations.ts");
const saved = await getConversation("cmw97hhtv0000v0kt3t3on4sr", "8769c757-b08a-4ae8-8908-9cdb050f665b");
console.log("version:", saved.conversation?.version, "msgs:", saved.messages.length);
for (const m of saved.messages.slice(-30)) {
  console.log((m.created_at || "").slice(0, 19), "|", m.role, "|", (m.content || "").slice(0, 160).replace(/\n/g, " "));
}
