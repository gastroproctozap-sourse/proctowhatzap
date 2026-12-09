import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
async function main() {
  const { mergeWaPatientsByDocument } = await import("../../src/lib/clinic/sync-service");
  const out = await mergeWaPatientsByDocument();
  console.log("merge:", JSON.stringify(out));
}
main();
