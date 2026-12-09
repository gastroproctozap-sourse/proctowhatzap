import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

async function main() {
  const cd = await import("../../src/lib/clinic/campaign-deps");
  const cs = await import("../../src/lib/clinic/campaign-service");
  const deps = cd.defaultCampaignDeps();
  if (!deps) { console.log("sem deps"); return; }
  const items = await cs.collectEligible(deps, "CONSULTA", new Date());
  console.log(`elegiveis CONSULTA: ${items.length}`);
  for (const i of items) {
    console.log(`- ${i.patientName} | ${i.phoneDigits} | jid=${i.jid} | ${i.startsAt} | ${i.serviceLabel} | ${i.professionalName} | key=${i.appointmentKey}`);
  }
  const ex = await cs.collectEligible(deps, "EXAMES", new Date());
  console.log(`elegiveis EXAMES: ${ex.length}`);
  for (const i of ex.slice(0, 10)) {
    console.log(`- ${i.patientName} | ${i.phoneDigits} | jid=${i.jid} | ${i.startsAt} | ${i.serviceLabel}`);
  }
}
main();
