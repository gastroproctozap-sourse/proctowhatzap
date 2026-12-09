import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope } = await import("../../src/lib/supabase/store.ts");

const scopedId = (...parts: string[]) => {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const convId = scopedId("whatsapp-conversation", "fh8uql", "559196324825@s.whatsapp.net");
console.log("whatsapp convId:", convId);

const conv = await store<any[]>(`ai_conversations?${scope({ owner_id: "eq.cmw97hhtv0000v0kt3t3on4sr", id: `eq.${convId}`, select: "id,title,version,updated_at" })}`).catch(e => { console.log("conv err", String(e).slice(0, 200)); return []; });
console.log("conversation row:", JSON.stringify(conv));

const msgs = await store<any[]>(`ai_messages?${scope({ conversation_id: `eq.${convId}`, select: "role,content,position,created_at", order: "position.desc", limit: "12" })}`).catch(e => { console.log("msgs err", String(e).slice(0, 200)); return []; });
console.log("\n=== últimas ai_messages do whatsapp ===");
for (const m of (msgs as any[]).reverse()) console.log(m.created_at, "|", m.role, "|", (m.content || "").slice(0, 120).replace(/\n/g, " "));

// busca por 981989492 via ilike
const hits = await store<any[]>(`ai_messages?${scope({ content: "ilike.*981989492*", select: "conversation_id,role,content,created_at", order: "created_at.desc", limit: "10" })}`).catch(e => { console.log("ilike err", String(e).slice(0, 200)); return []; });
console.log("\n=== hits ilike 981989492 ===", (hits as any[]).length);
for (const m of hits as any[]) console.log(m.created_at, "|", m.conversation_id?.slice(0, 8), "|", m.role, "|", (m.content || "").slice(0, 120));

// patients com esse telefone no clinic_patients
const { store: st2, scope: sc2 } = await import("../../src/lib/supabase/store.ts");
const pats = await st2<any[]>(`clinic_patients?${sc2({ phone_digits: "like.*981989492*", select: "id,full_name,phone_digits,identification_state", limit: "10" })}`).catch(e => { console.log("patients err", String(e).slice(0, 200)); return []; });
console.log("\n=== clinic_patients *981989492 ===");
for (const p of pats as any[]) console.log(JSON.stringify(p));
