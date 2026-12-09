import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import { detectSchedulingIntent } from "../../src/lib/clinic/menu-router";
import { isInformationalIntent, isSideQuestion, isCompoundQuestionWithScheduling } from "../../src/lib/clinic/conversation-style";

const msgs = [
  "Gostaria de informações sobre o Dr. Acácio",
  "gostaria de saber sobre o dr acacio",
  "Quero informações sobre a clínica",
  "preciso de informações para remarcar",
  "quero agendar consulta com o dr acacio",
  "gostaria de uma consulta com o Dr. Acácio",
  "quero saber o valor da consulta",
  "segunda de manhã",
  "Dr. Acácio",
  "me conta sobre o dr acacio",
];
for (const m of msgs) {
  const a = analyzePatientMessage(m);
  console.log(JSON.stringify({
    m,
    kind: a.kind, service: a.service, infoTopic: a.infoTopic,
    sched: detectSchedulingIntent(m)?.id ?? null,
    info: isInformationalIntent(m), side: isSideQuestion(m),
    compound: isCompoundQuestionWithScheduling(m),
  }));
}
