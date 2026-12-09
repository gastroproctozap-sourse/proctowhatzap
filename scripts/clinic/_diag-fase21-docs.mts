// FASE 2.1 — documentos de IA (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store } = await import("../../src/lib/supabase/store");

const docs = await store<any[]>(
  `ai_documents?select=id,title,kind,status,updated_at&order=updated_at.desc&limit=60`,
  { method: "GET" },
).catch(e => { console.log("docs erro:", String(e).slice(0, 200)); return []; });
console.log("===== ai_documents =====");
for (const d of docs) console.log(d.updated_at, "|", d.kind, "|", d.status, "|", (d.title || "").slice(0, 90));

const vers = await store<any[]>(
  `ai_document_versions?select=id,document_id,version,status,created_at&order=created_at.desc&limit=30`,
  { method: "GET" },
).catch(e => { console.log("versions erro:", String(e).slice(0, 200)); return []; });
console.log("\n===== ai_document_versions =====");
for (const v of vers) console.log(v.created_at, "| doc:", (v.document_id || "").slice(0, 8), "| v" + v.version, "|", v.status);
