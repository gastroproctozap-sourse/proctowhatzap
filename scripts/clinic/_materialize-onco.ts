import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const { materializeScheduleRange } = await import("../../src/lib/clinic/slot-agenda");
  const r = await materializeScheduleRange("2026-12-02", "2026-12-31");
  console.log(JSON.stringify(r, null, 1));
}
main().catch(e => { console.error("FALHOU:", e); process.exit(1); });
