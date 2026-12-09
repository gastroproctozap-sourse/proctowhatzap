import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope, clinicId } = await import("../../src/lib/supabase/store.ts");

const cid = clinicId();
console.log("clinicId:", cid);

// conversas atualizadas recentemente
const convs = await store<any[]>(`ai_conversations?${scope({ select: "id,owner_id,title,version,updated_at", order: "updated_at.desc", limit: "15" })}`);
console.log("\n=== ai_conversations ===");
for (const c of convs) console.log(c.id, "|", c.owner_id, "|", c.updated_at, "|", (c.title || "").slice(0, 60));

// mensagens mais recentes de qualquer conversa
const msgs = await store<any[]>(`ai_messages?${scope({ select: "conversation_id,role,content,position,created_at", order: "created_at.desc", limit: "40" })}`);
console.log("\n=== ai_messages (40 mais recentes) ===");
for (const m of msgs.reverse()) console.log(m.created_at, "|", m.conversation_id?.slice(0, 8), "|", m.role, "|", (m.content || "").slice(0, 140).replace(/\n/g, " "));

// busca por 981989492 em conteúdo
const hits = await store<any[]>(`ai_messages?${scope({ content: "like.*981989492*", select: "conversation_id,role,content,created_at", order: "created_at.desc", limit: "10" })}`).catch(e => { console.log("like err", String(e).slice(0, 150)); return []; });
console.log("\n=== hits 981989492 ===", hits.length);
for (const m of hits) console.log(m.created_at, "|", m.role, "|", (m.content || "").slice(0, 140));
