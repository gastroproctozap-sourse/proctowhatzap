import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { interpretClinicMessage } from "../../src/lib/llm/interpret";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
const msgs = [
  "Sobre a clínica",
  "O que a clínica Procto Gastro faz?",
  "Sobre a clínica Procto Gastro",
  "quais especialidades a clínica atende?",
  "me conta sobre a proctogastro",
];
async function main() {
  for (const m of msgs) {
    const a = analyzePatientMessage(m);
    const s = await interpretClinicMessage({ message: m, context: { activeFlow: "consultations", memoryContext: null, lastAssistant: "Qual especialidade?", recentUserMessages: ["quero agendar consulta"], knownEntities: [] } });
    console.log("MSG: " + m);
    console.log("  det: kind=" + a.kind + " infoTopic=" + (a.infoTopic ?? "-") + " amb=" + a.ambiguities.join(","));
    console.log("  sem: " + JSON.stringify(s));
    await new Promise(r => setTimeout(r, 400));
  }
}
main();
