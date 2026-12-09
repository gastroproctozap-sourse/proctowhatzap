import "./_attend-test-env";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
async function main() {
  for (const m of [
    "gostaria de saber se consigo atendimento essa semana",
    "vocês conseguem me encaixar?",
    "quero ver os horários livres",
    "será que tem como eu ser atendida semana que vem",
  ]) console.log(JSON.stringify(analyzePatientMessage(m)), "<-", m);
}
main();
