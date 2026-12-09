// Probe somente-leitura dos cenários obrigatórios + variantes adversariais.
// Uso: node --import tsx scripts/clinic/_ctx-probe.ts
import "./_attend-test-env";
import { attend, attendanceDependencies } from "../../src/lib/llm/attend";
import { getFlowStateStore } from "../../src/lib/clinic/flow-state-store";
import { analyzePatientMessage } from "../../src/lib/clinic/intent-engine";
import type { KnowledgeSource } from "../../src/lib/knowledge/rag";

const CLINIC = "probe-clinic";
const OWNER = "probe-owner";
const PRECO_DOC: KnowledgeSource = {
  document_id: "d-preco", version: 1, title: "Tabela de preços", source: "base",
  content: "Consulta com gastroenterologista: R$ 380,00. Colonoscopia particular: R$ 1.200,00.", similarity: 0.9,
};
const PREPARO_DOC: KnowledgeSource = {
  document_id: "d-prep", version: 1, title: "Preparo colonoscopia", source: "base",
  content: "Preparo para colonoscopia: jejum de 8 horas e uso de laxante conforme orientação.", similarity: 0.9,
};
const ENDERECO_DOC: KnowledgeSource = {
  document_id: "d-end", version: 1, title: "Contato e endereço", source: "base",
  content: "A clínica fica na Avenida Principal, 123, Belém. Telefone: (91) 99999-0000.", similarity: 0.9,
};

function fakeDeps() {
  const conversations = new Map<string, { messages: { role: string; content: string; request_id?: string; sources?: unknown[] }[]; version: number }>();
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
    retrieveKnowledge: async (q: string) => {
      const lq = q.toLowerCase();
      if (/endereco|endereço|onde fica|telefone/.test(lq)) return [ENDERECO_DOC];
      if (/preparo|jejum|esofag|colonoscop/.test(lq)) return [PREPARO_DOC];
      return [PRECO_DOC];
    },
    generateClinicReply: async (_ctx: unknown, _f: unknown, sources?: KnowledgeSource[]) => {
      const s = sources?.[0]?.content ?? "";
      return { message: { role: "assistant" as const, content: `LLM: ${s.slice(0, 120)}` } };
    },
    clinicQuery: async () => ({}),
    consultationAgenda: null,
  } as unknown as typeof attendanceDependencies;
  return { deps, conversations };
}

const flowStates = getFlowStateStore();
let seq = 0;
const nextRequest = () => `probe-${++seq}`;

async function turn(cid: string, msg: string, deps: typeof attendanceDependencies) {
  const r = await attend({ ownerId: OWNER, conversationId: cid, requestId: nextRequest(), message: msg }, deps);
  const fs = await flowStates.get(`${CLINIC}:${OWNER}:${cid}`);
  const a = analyzePatientMessage(msg);
  console.log(`\n>>> "${msg}"`);
  console.log(`    analysis: kind=${a.kind} service=${a.service} topic=${a.infoTopic} spec=${a.specialty} date=${a.date} period=${a.period} amb=${a.ambiguities}`);
  console.log(`    flow: ${fs?.activeFlow ?? "none"} step=${fs?.step ?? "-"}`);
  console.log(`    reply: ${r.message.content.slice(0, 140).replace(/\n/g, " | ")}`);
}

async function main() {
  // C1 — preço por especialidade
  {
    const { deps } = fakeDeps();
    await turn("c1", "Quanto custa o gastro?", deps);
  }
  // C2 — agendamento com data relativa + período
  {
    const { deps } = fakeDeps();
    await turn("c2", "Quero marcar consulta amanhã cedo.", deps);
  }
  // C3 — "Tem para outro dia?" após oferta/contexto de agenda
  {
    const { deps } = fakeDeps();
    await turn("c3", "Quero agendar consulta com gastro na sexta de manhã", deps);
    await turn("c3", "Tem para outro dia?", deps);
  }
  // C4 — preparo de entidade fora do vocabulário
  {
    const { deps } = fakeDeps();
    await turn("c4", "Me envie o preparo de esofagia.", deps);
  }
  // C5 — endereço institucional após exame
  {
    const { deps } = fakeDeps();
    await turn("c5", "preparo de colonoscopia", deps);
    await turn("c5", "Qual o endereço?", deps);
  }
  // C6 — handoff (coordinator cobre; testar fallback do attend)
  {
    const { deps } = fakeDeps();
    await turn("c6", "Quero falar com uma pessoa.", deps);
    await turn("c6b", "preciso de um humano agora", deps);
  }
  // C7 — referência "esse exame"
  {
    const { deps } = fakeDeps();
    await turn("c7", "quanto custa a colonoscopia?", deps);
    await turn("c7", "Quanto custa esse exame?", deps);
  }
  // C8 — mudanças sucessivas de assunto
  {
    const { deps } = fakeDeps();
    await turn("c8", "quero agendar consulta gastro amanhã de manhã", deps);
    await turn("c8", "aliás, qual o telefone da clínica?", deps);
    await turn("c8", "e o preparo da colonoscopia?", deps);
    await turn("c8", "volta pro agendamento: prefiro sexta", deps);
  }
  // C9 — composta: preço + agenda + preferência
  {
    const { deps } = fakeDeps();
    await turn("c9", "quanto custa a consulta com gastro? quero marcar pra semana que vem de tarde", deps);
  }
  // Adversariais — erros de digitação / espontâneo
  {
    const { deps } = fakeDeps();
    await turn("t1", "quanto custa o gasto?", deps);          // typo: gasto→gastro
    await turn("t2", "quero marca consulta", deps);           // typo: marca
    await turn("t3", "oi, queria saber se tem horario pra colonoscopia semana que vem", deps); // espontâneo
    await turn("t4", "me passa o preparo da colonoscopia pfv", deps);
    await turn("t5", "quanto ta a consulta", deps);           // gíria "ta"
    await turn("t6", "dá pra marcar exame amanhã?", deps);
  }
  console.log("\nDONE");
}

main().catch((e) => { console.error(e); process.exit(1); });
