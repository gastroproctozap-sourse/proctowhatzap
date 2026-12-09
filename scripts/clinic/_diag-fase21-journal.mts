// FASE 2.1 — decodifica entradas do journal de hoje (somente leitura)
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { createResponseJournal, scopedId } = await import("../../src/modules/whatsapp/ai/journal");
const { clinicId } = await import("../../src/lib/supabase/store");
const fs = await import("node:fs");
const path = await import("node:path");
const crypto = await import("node:crypto");

const root = path.join(process.cwd(), "data/whatsapp-ai");
const files = fs.readdirSync(root).filter(f => f.endsWith(".json"));
const byHash = new Map(files.map(f => [f.replace(/\.json$/, ""), f]));

const candidates: string[] = [];
const sids = ["fh8uql", "demo-ai-tf02-whatsapp", "demo-ai-tf02-whatsapp-fresh", "demo-ai-tf02-whatsapp-fresh-2"];
const jids = ["559196324825@s.whatsapp.net", "234058621665467@lid"];
for (const sid of sids) for (const jid of jids) {
  candidates.push(JSON.stringify([sid, jid]));
  candidates.push(`clinic-flow-state:${clinicId()}:cmw97hhtv0000v0kt3t3on4sr:${scopedId("whatsapp-conversation", sid, jid)}`);
}
// human-referrals index
for (const sid of sids) candidates.push(JSON.stringify(["human-referrals", sid]));

const matched = new Map<string, string>();
for (const k of candidates) {
  const h = crypto.createHash("sha256").update(k).digest("hex");
  if (byHash.has(h)) matched.set(h, k);
}
console.log("candidatos que batem com arquivos:", matched.size);
for (const [h, k] of matched) console.log(" ", h.slice(0, 12), "<=", k.slice(0, 110));

// arquivos modificados hoje
const today = new Date(); today.setHours(0, 0, 0, 0);
const recent = files.filter(f => fs.statSync(path.join(root, f)).mtime >= today);
console.log("\narquivos modificados hoje:", recent.length);
const journal = createResponseJournal();
for (const f of recent) {
  const h = f.replace(/\.json$/, "");
  const key = matched.get(h);
  if (!key) { console.log("??", f, "(chave desconhecida)"); continue; }
  try {
    const v = await journal.read(key);
    console.log("\n###", f.slice(0, 12), "key:", key.slice(0, 100));
    console.log(JSON.stringify(v, null, 1).slice(0, 3000));
  } catch (e) { console.log("erro leitura", f, String(e).slice(0, 120)); }
}
