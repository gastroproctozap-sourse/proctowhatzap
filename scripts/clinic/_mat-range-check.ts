import { materializeScheduleRange } from "../../src/lib/clinic/slot-agenda";
async function main() {
  const r = await materializeScheduleRange("2026-12-07", "2026-12-13");
  console.log(JSON.stringify({ from: r.from, to: r.to, days: r.days, generated: r.generated, skippedNoDuration: r.skippedNoDuration, skippedRules: r.skippedRules.length }));
  try { await materializeScheduleRange("2026-12-01", "2027-06-01"); } catch (e: any) { console.log("RANGE_CAP", e.message); }
  try { await materializeScheduleRange("2026-12-10", "2026-12-01"); } catch (e: any) { console.log("INVERTED", e.message); }
}
main().catch(e => { console.error(e); process.exit(1); });
