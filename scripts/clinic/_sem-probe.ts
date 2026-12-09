import "./_attend-test-env";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";

async function main() {
  const deps = {
    ...attendanceDependencies, clinicId: () => "sem-test-clinic",
    getConversation: async (_o: string, c: string) => ({ conversation: { id: c, version: 0 }, messages: [] as never[] }),
    commitTurn: async () => ({ message: { role: "assistant" as const, content: "x" } }),
    lookup: async () => ({ outcome: "not_found" as const }), availability: async () => ({}),
    retrieveKnowledge: async () => [], generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "x" } }),
    clinicQuery: async () => ({}), consultationAgenda: null,
    interpret: async () => ({ primaryIntent: "schedule" as const, service: "consultation" as const, infoTopic: null, entity: null, referenceEntity: null, needsClarification: false, confidence: "high" as const }),
  } as never;

  for (const msg of ["pode verificar um horário pra mim?", "Tem para outro dia?"]) {
    console.log("MSG:", msg);
    console.log("ANALYSIS", JSON.stringify(analyzePatientMessage(msg)));
    const r = await attend({ ownerId: "o", conversationId: "c-" + msg.slice(0, 4), requestId: "r-" + msg.slice(0, 4), message: msg }, deps);
    console.log("REPLY", r.message.content.slice(0, 160));
    console.log("FLOW", JSON.stringify(await getFlowStateStore().get(`sem-test-clinic:o:c-${msg.slice(0, 4)}`)));
  }
}
main();
