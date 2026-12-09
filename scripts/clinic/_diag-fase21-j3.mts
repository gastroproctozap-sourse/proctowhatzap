// FASE 2.1 — força bruta de chaves candidatas do journal (somente leitura)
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

const sids = ["fh8uql", "demo-ai-tf02-whatsapp", "demo-ai-tf02-whatsapp-fresh", "demo-ai-tf02-whatsapp-fresh-2"];
const jids = [
  "559196324825@s.whatsapp.net", "234058621665467@lid",
  "5591996324825@s.whatsapp.net", "55091996324825@s.whatsapp.net",
];
const keys: string[] = [];
for (const sid of sids) {
  for (const jid of jids) {
    keys.push(JSON.stringify([sid, jid]));
    keys.push(JSON.stringify(["response", sid, jid]));
    keys.push(JSON.stringify(["attendance-intro", sid, jid]));
    for (let v = 0; v <= 40; v++) keys.push(JSON.stringify(["attendance-intro-recovery", sid, jid, v]));
    keys.push(`clinic-flow-state:${clinicId()}:cmw97hhtv0000v0kt3t3on4sr:${scopedId("whatsapp-conversation", sid, jid)}`);
    keys.push(`clinic-flow-state:${clinicId()}:cmw97hhtv0000v0kt3t3on4sr:${scopedId("whatsapp-conversation", sid, jid.replace("@s.whatsapp.net", "@lid"))}`);
  }
  keys.push(JSON.stringify(["human-referrals", sid]));
}

const matched = new Map<string, string>();
for (const k of keys) {
  const h = crypto.createHash("sha256").update(k).digest("hex");
  if (byHash.has(h) && !matched.has(h)) matched.set(h, k);
}
console.log("matches:", matched.size, "de", files.length, "arquivos");

const journal = createResponseJournal();
const today = new Date(); today.setHours(0, 0, 0, 0);
for (const [h, k] of matched) {
  const f = path.join(root, h + ".json");
  const mt = fs.statSync(f).mtime;
  const tag = mt >= today ? "HOJE" : mt.toISOString().slice(0, 10);
  let preview = "";
  try { preview = JSON.stringify(await journal.read(k))?.slice(0, 220); } catch { preview = "(erro)"; }
  console.log(`\n[${tag}] ${mt.toISOString()} ${h.slice(0, 10)} <= ${k.slice(0, 90)}\n   ${preview}`);
}
