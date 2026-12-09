// Verificação somente-leitura: buildSpecialtyResolver resolve
// Dr. Acácio → Proctologia para slots XCLINIC sem regra de procedimento.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { buildSpecialtyResolver } = await import("../../src/lib/clinic/real-agenda");
  const { listScheduleRules } = await import("../../src/lib/clinic/slot-agenda");
  const { listCatalog } = await import("../../src/lib/clinic/agenda-store");

  const [rules, procs, links] = await Promise.all([
    listScheduleRules({ activeOnly: true }).catch(() => []),
    listCatalog("PROCEDURE").catch(() => []),
    listCatalog("PROFESSIONAL_SPECIALTY").catch(() => []),
  ]);
  const catalog = [...procs, ...links];
  const resolve = buildSpecialtyResolver(rules, catalog);

  const specs = await listCatalog("SPECIALTY").catch(() => []);
  const specName = new Map(specs.map(s => [s.id, s.name]));

  // Slot sintético do Dr. Acácio (XCLINIC, sem regra aplicável → source 'none')
  const slot: never = {
    id: "verify", clinic_id: "", source: "XCLINIC", source_slot_key: "k",
    service: null, starts_at: "2026-01-05T11:00:00.000Z", ends_at: null,
    status: "AVAILABLE", professional_id: "89f426ea-4add-4bcc-ad19-dd0a8646b608",
    specialty_id: null, is_local_request: false, source_synced_at: null,
  } as never;
  const effective = { kind: "CONSULTA", source: "none", ruleId: null, procedureId: null, durationMinutes: null, ruleRole: null } as never;
  const resolved = resolve(slot, effective);
  console.log("resolved specialty_id:", resolved);
  console.log("resolved name:", resolved ? specName.get(resolved) : "—");
  console.log(resolved && specName.get(resolved) === "Proctologia" ? "PASS Acácio→Proctologia" : "FAIL");
}
main();
