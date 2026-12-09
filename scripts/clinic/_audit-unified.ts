import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { store, scope } from "../../src/lib/supabase/store";
import { listScheduleRules } from "../../src/lib/clinic/slot-agenda";

async function main() {
  const [catalog, rules, links] = await Promise.all([
    store<any[]>("clinic_catalog_items?" + scope({ select: "id,kind,source,source_id,name,code,professional_id,specialty_id,convenio_id,active", active: "eq.true" })),
    listScheduleRules({ activeOnly: false }),
    store<any[]>("clinic_catalog_items?" + scope({ select: "id,kind,source,name,professional_id,specialty_id,attributes", kind: "eq.PROFESSIONAL_SPECIALTY" })),
  ]);

  console.log("=== CATÁLOGO ===");
  for (const c of catalog.sort((a, b) => a.kind.localeCompare(b.kind) || a.source.localeCompare(b.source))) {
    console.log(`${c.kind} | ${c.source} | ${c.source_id} | ${c.name} | id=${c.id.slice(0, 8)} | active=${c.active}${c.specialty_id ? ` | spec=${c.specialty_id.slice(0, 8)}` : ""}${c.professional_id ? ` | prof=${c.professional_id.slice(0, 8)}` : ""}`);
  }

  console.log("\n=== VÍNCULOS PROFESSIONAL_SPECIALTY ===");
  for (const l of links) console.log(JSON.stringify(l));

  console.log("\n=== REGRAS ===");
  for (const r of rules) {
    console.log(`${r.id.slice(0, 8)} | prof=${r.professional_id.slice(0, 8)} | wd=${r.weekday} | ${String(r.window_start).slice(0, 5)}-${String(r.window_end).slice(0, 5)} | ${r.classification} | proc=${r.procedure_id?.slice(0, 8) ?? "-"} | dur=${r.duration_minutes} | int=${r.interval_minutes} | active=${r.active} | valid=${r.valid_from ?? "-"}→${r.valid_to ?? "-"} | ${r.note ?? ""}`);
  }
}

main().catch(e => { console.error("ERR", e); process.exit(1); });
