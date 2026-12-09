// Simula os Testes A e B do defeito contra catálogo/agenda reais.
// WA_AKG_TEST_MODE => flow-state em memória (sem journal em disco).
// Somente leitura no Supabase; nenhuma mensagem real é enviada.
process.env.WA_AKG_TEST_MODE = "true";
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "sim-secret";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

type StoredMessage = { role: string; content: string; request_id?: string; sources?: unknown[]; created_at?: string };

async function main() {
  const { attend, attendanceDependencies } = await import("../../src/lib/llm/attend");
  const conversations = new Map<string, { messages: StoredMessage[]; version: number }>();
  const deps = {
    ...attendanceDependencies,
    clinicId: () => "sim-ab-clinic",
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
      const now = new Date().toISOString();
      saved.messages.push({ role: "user", content: question, request_id: requestId, created_at: now });
      saved.messages.push({ role: "assistant", content: answer, request_id: requestId, sources, created_at: now });
      saved.version++;
      return { conversationId, message: { role: "assistant" as const, content: answer }, sources };
    },
    lookup: async () => ({ outcome: "not_found" as const }),
    availability: async () => ({}),
    retrieveKnowledge: async () => [],
    generateClinicReply: async () => ({ message: { role: "assistant" as const, content: "sem fonte" } }),
    clinicQuery: async () => ({}),
    consultationAgenda: null,
  } as unknown as typeof attendanceDependencies;

  const handoffOf = (r: unknown) => (r as { humanHandoff?: boolean }).humanHandoff;
  let seq = 0;
  const send = async (conv: string, msg: string) => {
    const r = await attend({ ownerId: "sim-owner", conversationId: conv, requestId: `req-${++seq}`, message: msg }, deps);
    console.log(`\n>>> ${msg}`);
    console.log(r.message.content);
    if (handoffOf(r)) console.log("[HUMAN HANDOFF]");
    return r;
  };

  console.log("########## TESTE A — convênio + grafia aproximada ##########");
  await send("sim-conv-a", "Quero marcar uma endoscopi com o Dr. Acácio pelo convênio Unimed.");
  await send("sim-conv-a", "segue a guia médica");

  console.log("\n########## TESTE B — exame + médico sem modalidade ##########");
  await send("sim-conv-b", "quero marca uma endoscopia com dr acacio");
  await send("sim-conv-b", "1"); // resposta curta não pode apagar a intenção
  await send("sim-conv-b", "convênio unimed");

  console.log("\n########## TESTE B2 — mesma abertura, resposta particular ##########");
  await send("sim-conv-b2", "quero marca uma endoscopia com dr acacio");
  await send("sim-conv-b2", "particular");

  console.log("\n########## TESTE G — regressão consulta ##########");
  await send("sim-conv-g", "quero marcar uma consulta com dr acacio");
}
main();
