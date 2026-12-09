import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import { detectMenuOption, detectSchedulingIntent } from "../../src/lib/clinic/menu-router";

const msgs = [
  "Quero agendar exame",
  "quero marcar um exame",
  "quero agendar consulta",
  "quero agendar com o gastro",
  "prefiro consulta particular",
  "consulta com a dra. Amanda",
  "tenho convênio unimed",
  "qual o horário da clínica?",
];
for (const m of msgs) {
  const a = analyzePatientMessage(m);
  console.log(JSON.stringify({
    m,
    kind: a.kind, service: a.service, amb: a.ambiguities,
    menu: detectMenuOption(m)?.id ?? null,
    sched: detectSchedulingIntent(m)?.id ?? null,
  }));
}
