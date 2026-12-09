import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

const questions = [
  "Quais exames a clínica realiza?",
  "e a colonoscopia, como funciona?",
  "Tem estacionamento? Quanto custa a consulta?",
  "Qual o preparo para manometria?",
  "Quais planos de saúde são aceitos?",
];

async function main() {
  for (const q of questions) {
    const raw = await retrieveKnowledge(q);
    const sel = selectRelevantKnowledge(q, raw, q);
    const r = await generateClinicReply([{ role: "user", content: q }], fetch, sel, { question: q, intentQuestion: q });
    console.log("=== Q: " + q);
    console.log("  fontes: " + sel.map(s => s.title).join(" | "));
    console.log("  → " + r.message.content.slice(0, 400).replace(/\n/g, " "));
    await new Promise(r2 => setTimeout(r2, 500));
  }
}
main().catch(e => console.log("ERR " + e.message));
