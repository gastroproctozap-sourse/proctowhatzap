import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";
async function main() {
  const q = "quanto custa uma consulta particular";
  const sel = selectRelevantKnowledge(q, await retrieveKnowledge(q), q);
  for (const s of sel) {
    const lines = s.content.split(/\n+/).filter(l => /consulta/i.test(l)).slice(0,3);
    console.log("DOC:", s.title, "| consulta-lines:", lines.length, lines.map(l=>l.trim().slice(0,60)).join(" ~~ "));
  }
}
main();
