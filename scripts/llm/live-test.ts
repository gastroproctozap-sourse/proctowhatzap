import { loadEnvConfig } from "@next/env";
import { generateClinicReply, LlmError } from "../../src/lib/llm/service";
import type { ConversationMessage } from "../../src/lib/llm/contracts";

loadEnvConfig(process.cwd());

async function main() {
  const messages: ConversationMessage[] = [{ role: "user", content: "Olá, sou um paciente fictício para teste. Quero marcar uma ultrassonografia." }];
  const first = await generateClinicReply(messages);
  console.log("Modelo:", first.model);
  console.log("Primeira resposta:", first.message.content);
  messages.push(first.message, { role: "user", content: "Qual é o preparo? Já pode confirmar para amanhã de manhã?" });
  const second = await generateClinicReply(messages);
  console.log("Resposta com contexto:", second.message.content);
  console.log("Teste real concluído. Nenhum agendamento foi criado.");
}
main().catch(error => {
  console.error(error instanceof LlmError ? `Falha no teste real (${error.status}): ${error.message}` : "Falha inesperada no teste real.");
  process.exitCode = 1;
});
