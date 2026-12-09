import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { listRealOfferableSlots } from "../../src/lib/clinic/real-agenda";
import { listScheduleRules, effectiveKindForSlot, listClassifications } from "../../src/lib/clinic/slot-agenda";
import { listSlotsBySource } from "../../src/lib/clinic/agenda-store";

async function main() {
  const rules = await listScheduleRules({ activeOnly: true });
  console.log("regras ativas:", rules.length);

  // Amostra de slots XCLINIC futuros e sua classe efetiva
  const slots = await listSlotsBySource({ source: "XCLINIC", status: "AVAILABLE", limit: 30 });
  const cls = await listClassifications(slots.map(s => s.id));
  const byKind = new Map<string, number>();
  for (const s of slots) {
    const info = effectiveKindForSlot(
      { source: s.source, service: s.service, professional_id: s.professional_id, starts_at: s.starts_at },
      cls.get(s.id) ?? null,
      rules,
    );
    const k = `${info.source}:${info.kind ?? "none"}`;
    byKind.set(k, (byKind.get(k) ?? 0) + 1);
  }
  console.log("classes efetivas (amostra 30):", Object.fromEntries(byKind));

  const consulta = await listRealOfferableSlots({ wanted: "CONSULTA", limit: 10 });
  console.log("ofertáveis CONSULTA:", consulta.length, consulta.slice(0, 3).map(r => `${r.slot.starts_at} ${r.effective.source}/${r.effective.kind}`));
}

main().catch(e => { console.error("ERR", e); process.exit(1); });
