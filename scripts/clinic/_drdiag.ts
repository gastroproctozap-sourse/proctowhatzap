import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import { detectSchedulingIntent, detectMenuOption } from "../../src/lib/clinic/menu-router";
import { isSideQuestion, isInformationalIntent } from "../../src/lib/clinic/conversation-style";
import { interpretClinicMessage } from "../../src/lib/llm/interpret";

const msgs = [
  "Gostaria de informações sobre o Dr. Acácio",
  "Quais planos de saúde a clínica aceita?",
  "gostaria de saber sobre o dr acacio",
];
async function main() {
for (const m of msgs) {
  const a = analyzePatientMessage(m);
  const sem = await interpretClinicMessage({
    message: m,
    context: { activeFlow: "consultations", memoryContext: null, lastAssistant: "Encontrei horários com o Dr. Demo. Escolha:", recentUserMessages: ["quero agendar consulta"], knownEntities: ["Dr. Acácio"] },
  });
  console.log(JSON.stringify({
    m,
    kind: a.kind, service: a.service, infoTopic: a.infoTopic ?? null, amb: a.ambiguities,
    sideQ: isSideQuestion(m), infoIntent: isInformationalIntent(m),
    menu: detectMenuOption(m)?.id ?? null, sched: detectSchedulingIntent(m)?.id ?? null,
    sem: sem ? { intent: sem.primaryIntent, topic: sem.infoTopic, entity: sem.entity, conf: sem.confidence } : null,
  }));
  await new Promise(r => setTimeout(r, 400));
}
}
main();
