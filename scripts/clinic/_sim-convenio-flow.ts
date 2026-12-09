import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { handleMenuOption } = await import("../../src/lib/clinic/menu-router");
  const opt = { id: "exams" as const, name: "Exames", via: "text" as const };
  for (const msg of [
    "quero marcar uma endoscopia com o dr acacio pelo convenio unimed",
    "quero marcar exame de endoscopia pelo convenio unimed",
    "quero marcar endoscopia particular com o dr acacio",
  ]) {
    const r = await handleMenuOption(opt, [], null, undefined, undefined, msg);
    console.log("\n=== MSG:", msg);
    console.log(r.response);
    console.log("STATE:", JSON.stringify({ flow: r.newState.activeFlow, step: r.newState.step, modality: r.newState.data.modality, guide: r.newState.data.examGuideStatus, prof: r.newState.data.professionalName }));
  }
}
main();
