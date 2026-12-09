import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const INSTR = 'Você é o interpretador semântico de mensagens de pacientes de uma clínica médica. Classifique a mensagem. Responda SOMENTE com JSON: {"primaryIntent":"schedule|info|social|handoff|schedule_change|other","service":"consultation|exam|procedure|null","infoTopic":"preco|preparo|convenio|endereco|contato|funcionamento|profissionais|resultado|null","entity":"texto ou null","referenceEntity":"texto ou null","needsClarification":true|false,"confidence":"high|low"}';

async function main() {
  for (const m of ["Sobre a clínica", "O que a clínica Procto Gastro faz?", "Sobre a clínica Procto Gastro", "quais especialidades a clínica atende?"]) {
    const r = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ model: process.env.OPENAI_MODEL, instructions: INSTR, input: [{ role: "user", content: "Fluxo ativo: consultations\n\nMensagem atual do paciente:\n" + m }], store: false, max_output_tokens: 400 }),
      signal: AbortSignal.timeout(20000),
    });
    const body: any = await r.json();
    const text = (body?.output ?? []).filter((i: any) => i?.type === "message").flatMap((i: any) => i.content ?? []).filter((p: any) => p?.type === "output_text").map((p: any) => p.text ?? "").join("").trim();
    console.log("MSG:", m, "| status:", r.status, "| out:", text.slice(0, 300));
    await new Promise(r2 => setTimeout(r2, 400));
  }
}
main().catch(e => console.log("ERR", e.message));
