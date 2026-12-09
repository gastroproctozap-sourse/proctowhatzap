import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";

async function main() {
  const questions = [
    "preparo de phmetria",
    "preparo de exame manometria anorretal",
    "qual o endereço da clínica",
  ];
  for (const q of questions) {
    try {
      const raw = await retrieveKnowledge(q);
      const sel = selectRelevantKnowledge(q, raw, q);
      console.log("\n=== " + q);
      console.log("raw=" + raw.length + " selected=" + sel.length);
      for (const s of sel) {
        console.log("- [" + (s.similarity ?? 0).toFixed(3) + "] " + s.title + " :: " + s.content.slice(0, 90).replace(/\n/g, " "));
      }
      if (!sel.length) for (const s of raw) console.log("  raw-only [" + (s.similarity ?? 0).toFixed(3) + "] " + s.title);
    } catch (e) {
      console.log("\n=== " + q + "\nERRO: " + (e as Error).message);
    }
  }
}
main();
