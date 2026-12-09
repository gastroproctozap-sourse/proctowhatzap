import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge } from "../../src/lib/knowledge/rag";

async function main() {
  const raw = await retrieveKnowledge("valor dos exames");
  for (const s of raw) {
    if (/VALOR DE EXAMES/i.test(s.title)) {
      console.log("=== " + s.title + " (sim " + s.similarity?.toFixed(3) + ") ===");
      console.log(s.content);
    }
    if (/CONV/i.test(s.title)) {
      console.log("=== " + s.title + " (sim " + s.similarity?.toFixed(3) + ") ===");
      console.log(s.content.slice(0, 2000));
    }
  }
}
main();
