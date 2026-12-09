import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { listScheduleRules, createUnifiedSlotContext } = await import("../../src/lib/clinic/slot-agenda");
  const { listMirrorSlots } = await import("../../src/lib/clinic/agenda-store");

  for (const date of ["2026-12-07", "2026-12-14"]) {
    const rules = await listScheduleRules({ activeOnly: true });
    const slots = await listMirrorSlots({
      from: new Date(`${date}T00:00:00-03:00`).toISOString(),
      to: new Date(`${date}T23:59:59-03:00`).toISOString(),
      status: "",
      limit: 200,
    });
    const ctx = createUnifiedSlotContext(rules, slots);
    const byKind: Record<string, number> = {};
    const samples: string[] = [];
    for (const s of slots) {
      const info = ctx.kindFor(s as never, null);
      const k = `${s.source}|${info.kind ?? "SEM"}|${info.source}`;
      byKind[k] = (byKind[k] ?? 0) + 1;
      if (info.kind == null && samples.length < 10) {
        samples.push(`${s.starts_at} prof=${String(s.professional_id).slice(0, 8)} src=${s.source} status=${s.status}`);
      }
    }
    console.log(`== ${date}: ${slots.length} slots ==`, JSON.stringify(byKind));
    for (const x of samples) console.log("  SEM:", x);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
