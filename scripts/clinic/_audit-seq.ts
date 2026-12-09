import "./_attend-test-env";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import { retrieveKnowledge, selectRelevantKnowledge, directPriceExcerptAnswer, directPriceAnswer, directKnowledgeAnswer } from "../../src/lib/knowledge/rag";

const CLINIC = "audit2-clinic";
const OWNER = "audit2-owner";
const flowStates = getFlowStateStore();
const flowKey = (cid: string) => `${CLINIC}:${OWNER}:${cid}`;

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
  commitTurn: async (ownerId: string, conversationId: string, requestId: string, _v: number, question: string, answer: string, sources: unknown[]) => {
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
} as unknown as typeof attendanceDependencies;

const SEQ: string[] = [
  "quero agendar uma consulta",       // inicia fluxo
  "Quanto custa a consulta?",          // info 1
  "Tem estacionamento?",               // info 2 (troca de assunto)
  "Qual o preparo para manometria?",   // info 3 (outra troca)
  "e a colonoscopia, como funciona?",   // anáfora contextual
  "pode ser quinta de manhã",          // retomada agenda
  "2",                                 // resposta numérica etapa
];

async function main() {
  const cid = "audit-seq";
  for (let i = 0; i < SEQ.length; i++) {
    const msg = SEQ[i];
    const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: `seq-${i}`, message: msg }, deps).catch(e => ({ message: { content: "ERRO: " + e.message } } as any));
    const fs = await flowStates.get(flowKey(cid));
    const raw = await retrieveKnowledge(msg);
    const sel = selectRelevantKnowledge(msg, raw, msg);
    const direct = sel.length ? (directPriceExcerptAnswer(msg, sel) ?? directPriceAnswer(msg, sel) ?? directKnowledgeAnswer(msg, sel)) : null;
    console.log(`--- [${i}] ${JSON.stringify(msg)}`);
    console.log(`    rag[${raw.length}]: ${raw.slice(0, 3).map(s => `${s.title}(${s.similarity?.toFixed(2)})`).join(" | ") || "-"}`);
    console.log(`    direct: ${direct ? direct.slice(0, 100).replace(/\n/g, " ") : "(LLM)"}`);
    console.log(`    → ${String(r.message.content).slice(0, 140).replace(/\n/g, " ")}`);
    console.log(`    fluxo: ${fs?.activeFlow ?? "none"} step=${fs?.step ?? "-"} lastQ=${fs?.lastQuestion ?? "-"}`);
    await new Promise(r2 => setTimeout(r2, 200));
  }
}
main().catch(e => { console.error(e); process.exit(1); });
