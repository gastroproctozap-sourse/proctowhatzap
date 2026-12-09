import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge, selectRelevantKnowledge } from "../../src/lib/knowledge/rag";
const PRE = ["antes","anterior","anteriores","preparo","preparar","preparacao","vespera","jejum","laxante","suspender"];
const POST = ["apos","depois","posterior","pos","recuperacao","alta","retomar","retorno","voltar","retorne"];
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
async function main() {
  const q = "preparo de endoscopia digestiva alta";
  const raw = await retrieveKnowledge(q);
  const sel = selectRelevantKnowledge(q, raw, q);
  for (const s of sel) {
    const t = new Set(norm(s.title + " " + s.source + " " + s.content).match(/\p{L}{3,}/gu) || []);
    console.log("TITLE:", s.title, "| pre:", PRE.filter(x => t.has(x)).join(","), "| post:", POST.filter(x => t.has(x)).join(","));
    console.log("FULL>>>", s.content);
    console.log("---");
  }
}
main();
