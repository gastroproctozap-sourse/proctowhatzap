import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";
import { generateClinicReply } from "../../src/lib/llm/service";

async function main() {
  const q = "Tem onde deixar o carro na clínica? Quanto custa?";
  const raw = await retrieveKnowledge(q);
  const sel = selectRelevantKnowledge(q, raw, q);
  const messages = [{ role: "user" as const, content: q }];
  const r = await generateClinicReply(messages, fetch, sel, { question: q, intentQuestion: q });
  console.log("ANSWER: " + r.message.content);
  console.log("sources meta: " + JSON.stringify(r.message.sources ?? null));
}
main().catch(e => console.log("ERR " + e.message));
