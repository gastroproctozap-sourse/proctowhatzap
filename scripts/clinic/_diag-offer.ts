import * as agenda from "../../src/lib/clinic/agenda-store";
import * as real from "../../src/lib/clinic/real-agenda";
import * as slotsLib from "../../src/lib/clinic/slot-agenda";

async function main() {
  const now = new Date().toISOString();
  const mirror = await agenda.listMirrorSlots({ from: now, status: "AVAILABLE", limit: 500 }).catch(e => ({ err: String(e) }));
  console.log("mirrorSlots:", Array.isArray(mirror) ? mirror.length : JSON.stringify(mirror));
  if (Array.isArray(mirror) && mirror[0]) console.log("first:", JSON.stringify(mirror[0]).slice(0, 400));
  for (const wanted of ["CONSULTA", "EXAME"] as const) {
    try {
      const r = await real.listRealOfferableSlots({ wanted, limit: 10 });
      console.log(`offerable ${wanted}:`, r.length);
      r.slice(0, 5).forEach(s => console.log("  ", s.slot.starts_at, s.slot.professional_id?.slice(0, 8), s.effective.kind, s.effective.source, s.slot.id.slice(0, 8)));
    } catch (e) {
      console.log(`offerable ${wanted} ERR:`, e instanceof Error ? e.message : e);
    }
  }
  const rules = await slotsLib.listScheduleRules({ activeOnly: true }).catch(() => []);
  console.log("rules ativas:", rules.length, "profissionais:", new Set(rules.map(r => r.professional_id)).size);
}
main().catch(e => { console.error("FATAL", e); process.exit(1); });
