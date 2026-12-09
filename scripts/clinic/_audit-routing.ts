import "./_attend-test-env";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import { isSideQuestion, isInformationalIntent, isCompoundQuestionWithScheduling, isScheduleChangeRequest } from "../../src/lib/clinic/conversation-style";
import { detectSchedulingIntent, detectMenuOption } from "../../src/lib/clinic/menu-router";
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer, mergeKnowledgeSources } from "../../src/lib/knowledge/rag";
import { interpretClinicMessage } from "../../src/lib/llm/interpret";

const CLINIC = "audit-clinic";
const OWNER = "audit-owner";
const flowStates = getFlowStateStore();
const flowKey = (cid: string) => `${CLINIC}:${OWNER}:${cid}`;

const consultationsState = (): ConversationFlowState => ({
  activeFlow: "consultations",
  data: { specialty: "Gastroenterologia" },
  step: 4,
  lastQuestion: "slot_selection",
});

function fakeDeps() {
  const conversations = new Map<string, { messages: any[]; version: number }>();
  const deps = {
    ...attendanceDependencies,
    clinicId: () => CLINIC,
    getConversation: async (ownerId: string, conversationId: string, allowNew = false) => {
      const key = `${ownerId}:${conversationId}`;
      let saved = conversations.get(key);
      if (!saved) {
        if (!allowNew) throw new Error("not found");
        saved = { messages: [], version: 0 };
        conversations.set(key, saved);
      }
      return { conversation: { id: conversationId, version: saved.version }, messages: saved.messages };
    },
    commitTurn: async (ownerId: string, conversationId: string, requestId: string, expectedVersion: number, question: string, answer: string, sources: unknown[]) => {
      const key = `${ownerId}:${conversationId}`;
      const saved = conversations.get(key)!;
      saved.messages.push({ role: "user", content: question, request_id: requestId });
      saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources });
      saved.version++;
      return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
    },
    lookup: async () => ({ outcome: "not_found" as const }),
    availability: async () => ({}),
    retrieveKnowledge,
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "[LLM]" } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
    interpret: interpretClinicMessage,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const MESSAGES: Array<{ label: string; msg: string; inFlow?: boolean }> = [
  { label: "preço consulta em fluxo", msg: "Quanto custa a consulta?", inFlow: true },
  { label: "estacionamento em fluxo", msg: "Tem estacionamento?", inFlow: true },
  { label: "endereço", msg: "Qual o endereço?", inFlow: true },
  { label: "info Dr. Acácio", msg: "Gostaria de informações sobre o Dr. Acácio.", inFlow: true },
  { label: "exames realizados", msg: "Quais exames a clínica realiza?", inFlow: true },
  { label: "preparo manometria", msg: "Qual o preparo para manometria?", inFlow: true },
  { label: "palavra solta 'Consulta.'", msg: "Consulta.", inFlow: true },
  { label: "assunto não relacionado", msg: "Vocês vendem passeios de barco?", inFlow: true },
  { label: "resposta numérica em etapa", msg: "2", inFlow: true },
  { label: "composta estacionamento+preço consulta", msg: "Tem estacionamento? Quanto custa a consulta?", inFlow: true },
  { label: "retomada agenda após info", msg: "Quero voltar ao agendamento", inFlow: true },
  { label: "endereço sem fluxo", msg: "Qual o endereço?" },
  { label: "exames sem fluxo", msg: "Quais exames a clínica realiza?" },
];

let seq = 0;
async function main() {
  for (const { label, msg, inFlow } of MESSAGES) {
    const cid = `audit-${++seq}`;
    if (inFlow) await flowStates.set(flowKey(cid), consultationsState());
    const a = analyzePatientMessage(msg);
    const sem = await interpretClinicMessage({ message: msg }).catch(() => null);
    const sched = detectSchedulingIntent(msg)?.id ?? null;
    const menu = detectMenuOption(msg);
    // Retrieval real na mensagem atual
    const raw = await retrieveKnowledge(msg);
    const sel = selectRelevantKnowledge(msg, raw, msg);
    const direct = sel.length ? (directPriceExcerptAnswer(msg, sel) ?? directPriceAnswer(msg, sel) ?? directKnowledgeAnswer(msg, sel)) : null;
    // attend real com fluxo
    const { deps } = fakeDeps();
    const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: `req-${seq}`, message: msg }, deps).catch(e => ({ message: { content: "ERRO: " + e.message } } as any));
    const fs = await flowStates.get(flowKey(cid));
    console.log("=== [" + label + "] " + JSON.stringify(msg));
    console.log("  det: kind=" + a.kind + " svc=" + a.service + " topic=" + a.infoTopic + " amb=" + JSON.stringify(a.ambiguities) + " sec=" + JSON.stringify(a.secondaryIntents));
    console.log("  style: side=" + isSideQuestion(msg) + " info=" + isInformationalIntent(msg) + " compound=" + isCompoundQuestionWithScheduling(msg) + " change=" + isScheduleChangeRequest(msg));
    console.log("  menu: sched=" + sched + " menu=" + (menu ? JSON.stringify(menu) : "null"));
    console.log("  sem: " + JSON.stringify(sem));
    console.log("  rag[" + raw.length + "]: " + raw.slice(0, 4).map(s => `${s.title}(${s.similarity?.toFixed(2)})`).join(" | "));
    console.log("  direct: " + (direct ? direct.slice(0, 120).replace(/\n/g, " ") : "(LLM)"));
    console.log("  attend → " + String(r.message.content).slice(0, 160).replace(/\n/g, " "));
    console.log("  fluxo depois: " + (fs?.activeFlow ?? "none") + " step=" + (fs?.step ?? "-"));
    await new Promise(r2 => setTimeout(r2, 300));
  }
}
main().catch(e => { console.error(e); process.exit(1); });
