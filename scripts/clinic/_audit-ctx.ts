import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { retrieveKnowledge } from "../../src/lib/knowledge/rag";

// Simula o retrievalQuestion REAL de knowledgeReply (não-standalone):
// últimos 3 turnos do usuário + mensagem atual + envelope de contexto.
const cases: Array<{ label: string; standalone: string; withContext: string }> = [
  {
    label: "preço de consulta após conversa de preparo",
    standalone: "quanto custa a consulta?",
    withContext: "quero saber o preparo da endoscopia\ne quais documentos eu preciso levar?\nquanto custa a consulta?\nContexto: o paciente se refere a \"endoscopia\" contexto do atendimento: exame: endoscopia",
  },
  {
    label: "convênio após conversa de exame",
    standalone: "vocês aceitam convênio unimed?",
    withContext: "me fala do preparo da ph metria\ne como é feito o exame?\nvocês aceitam convênio unimed?\nContexto: o paciente se refere a \"ph metria\" contexto do atendimento: exame: ph metria",
  },
  {
    label: "valor de exame após conversa de consulta",
    standalone: "quanto custa a manometria anorretal?",
    withContext: "quero marcar consulta com gastroenterologia\nqual o valor da consulta?\nquanto custa a manometria anorretal?\nContexto: o paciente se refere a \"gastro\" contexto do atendimento: especialidade: gastroenterologia",
  },
  {
    label: "anáfora legítima (precisa de contexto)",
    standalone: "e o preparo?",
    withContext: "quero marcar colonoscopia\ne o preparo?\nContexto: o paciente se refere a \"colonoscopia\"",
  },
];

async function top3(q: string) {
  const raw = await retrieveKnowledge(q);
  return raw.slice(0, 3).map(s => s.title.slice(0, 34) + " [" + s.similarity.toFixed(3) + "]").join(" | ");
}

async function main() {
  for (const c of cases) {
    console.log("=== " + c.label);
    console.log("  SO msg: " + await top3(c.standalone));
    console.log("  CTX   : " + await top3(c.withContext));
    await new Promise(r => setTimeout(r, 400));
  }
}
main().catch(e => console.log("ERR " + e.message));
