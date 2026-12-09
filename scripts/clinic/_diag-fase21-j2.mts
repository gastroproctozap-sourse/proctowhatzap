import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { createResponseJournal, scopedId } = await import("../../src/modules/whatsapp/ai/journal");
const { clinicId } = await import("../../src/lib/supabase/store");
const fs = await import("node:fs");
const path = await import("node:path");

const journal = createResponseJournal();
const keys = [
  JSON.stringify(["fh8uql", "559196324825@s.whatsapp.net"]),
  `clinic-flow-state:${clinicId()}:cmw97hhtv0000v0kt3t3on4sr:${scopedId("whatsapp-conversation", "fh8uql", "559196324825@s.whatsapp.net")}`,
  JSON.stringify(["human-referrals", "fh8uql"]),
];
for (const k of keys) {
  const v = await journal.read(k);
  console.log("\n### KEY:", k.slice(0, 120));
  console.log(JSON.stringify(v, null, 1)?.slice(0, 4000));
}
// mtimes dos 3 arquivos
const crypto = await import("node:crypto");
for (const k of keys) {
  const h = crypto.createHash("sha256").update(k).digest("hex");
  const f = path.join(process.cwd(), "data/whatsapp-ai", h + ".json");
  if (fs.existsSync(f)) console.log("mtime:", fs.statSync(f).mtime.toISOString(), h.slice(0, 12));
}
