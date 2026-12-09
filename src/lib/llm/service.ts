import { CLINIC_INSTRUCTIONS, type ConversationMessage } from "./contracts";
import { storeConfigured } from "../supabase/store";
import { hasValidKnowledgeCitations, knowledgeInstructions, selectRelevantKnowledge, type KnowledgeSource, unsupportedKnowledgeFallback } from "../knowledge/rag";
import { validateKnowledgeAnswerSemantically } from "../knowledge/semantic-validator";
import { logger } from "../logger";

export class LlmError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

type ProviderConfig = { model: string; hasApiKey: boolean };

export function openAiConfig(): ProviderConfig {
  const dedicatedModel = process.env.OPENAI_MODEL?.trim();
  const model = dedicatedModel || (process.env.LLM_PROVIDER === "groq" ? "" : process.env.LLM_MODEL?.trim()) || "";
  return { model, hasApiKey: Boolean(process.env.OPENAI_API_KEY?.trim()) };
}

export function getLlmStatus() {
  const enabled = process.env.LLM_ENABLED === "true";
  const config = openAiConfig();
  return {
    enabled,
    provider: "openai" as const,
    model: config.model,
    hasApiKey: config.hasApiKey,
    fallbackProvider: null,
    configured: enabled && config.hasApiKey && Boolean(config.model),
    stage: "test" as const,
    persistentHistory: storeConfigured(),
    ragEnabled: storeConfigured(),
    whatsappEnabled: false,
  };
}

type ProviderResponse = {
  status?: string;
  output?: Array<{ type: string; role?: string; content?: Array<{ type: string; text?: string; refusal?: string }> }>;
};

function safeAppointmentResponse(text: string) {
  const claimsConfirmation = text.split(/[.!?\n]+/).some(clause => {
    if (/\b(não|nao|nunca|jamais|sem|nenhum|nenhuma)\b/i.test(clause)) return false;
    return /\b(?:confirmad[oa]s?|agendad[oa]s?|reservad[oa]s?|marcad[oa]s?|realizad[oa]s?)\b/i.test(clause)
      && /\b(?:consulta|exame|hor[aá]rio|agendamento|marca[cç][aã]o|est[aá]|foi|ficou|confirmei|marquei|agendei|reservei|confirmado)\b/i.test(clause);
  });
  return claimsConfirmation
    ? "Não posso confirmar consultas ou exames por este atendimento. A recepção precisa verificar a solicitação; nenhum horário foi reservado."
    : text;
}

async function generateOpenAiReply(messages: ConversationMessage[], fetcher: typeof fetch, sources: KnowledgeSource[] | undefined, model: string) {
  if (!process.env.OPENAI_API_KEY?.trim() || !model) throw new LlmError("O provedor OpenAI não está configurado.", 503);
  let response: Response;
  try {
    response = await fetcher("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, instructions: CLINIC_INSTRUCTIONS + (sources ? knowledgeInstructions(sources) : ""), input: messages, store: false, max_output_tokens: 1800 }),
      signal: AbortSignal.timeout(45000),
    });
  } catch { throw new LlmError("O serviço de IA não respondeu. Tente novamente ou procure o atendente.", 503); }
  if (!response.ok) {
    if (response.status === 429) throw new LlmError("O provedor de IA atingiu um limite de uso ou de saldo. Verifique a conta da API.", 429);
    if (response.status === 401 || response.status === 403) throw new LlmError("O provedor recusou a credencial de IA. Revise a chave e as permissões no servidor.", 503);
    throw new LlmError("O provedor de IA não conseguiu responder. Verifique o modelo e a configuração no servidor.", 502);
  }
  let result: ProviderResponse;
  try { result = await response.json(); } catch { throw new LlmError("Resposta inválida do provedor de IA.", 502); }
  if (!result || result.status !== "completed") throw new LlmError("A IA não concluiu a resposta. Tente uma pergunta mais curta.", 502);
  if (!Array.isArray(result.output) || result.output.some(item => !item || typeof item.type !== "string" || (item.content !== undefined && (!Array.isArray(item.content) || item.content.some(part => !part || typeof part.type !== "string" || (part.text !== undefined && typeof part.text !== "string")))))) throw new LlmError("Resposta inválida do provedor de IA.", 502);
  const text = result.output?.filter(item => item.type === "message" && item.role === "assistant")
    .flatMap(item => item.content || []).filter(item => item.type === "output_text").map(item => item.text || "").join("\n").trim();
  if (!text) throw new LlmError("A IA não retornou uma resposta de texto. Procure o atendente.", 502);
  return { message: { role: "assistant" as const, content: text }, model, provider: "openai" };
}

export async function generateClinicReply(
  messages: ConversationMessage[],
  fetcher: typeof fetch = fetch,
  sources?: KnowledgeSource[],
  relevance?: { question: string; intentQuestion: string; requestId?: string },
) {
  if (process.env.LLM_ENABLED !== "true") throw new LlmError("O serviço de IA está desabilitado.", 503);
  const config = openAiConfig();
  if (!config.hasApiKey || !config.model) throw new LlmError("Configure a chave OpenAI e um modelo OpenAI no servidor.", 503);
  const userMessages = messages.filter(message => message.role === "user" && !message.content.includes("identificação pendente da recepção")).slice(-3);
  const question = relevance?.question || userMessages.map(message => message.content).join("\n").slice(-8000);
  const intentQuestion = relevance?.intentQuestion || userMessages.at(-1)?.content || "";
  const relevantSources = sources === undefined ? undefined : selectRelevantKnowledge(question, sources, intentQuestion);
  if (relevantSources && !relevantSources.length) {
    return { message: { role: "assistant" as const, content: unsupportedKnowledgeFallback() }, model: config.model, provider: "openai" as const };
  }
  const reply = await generateOpenAiReply(messages, fetcher, relevantSources, config.model);
  let content: string;
  if (relevantSources && !hasValidKnowledgeCitations(reply.message.content, relevantSources, question)) {
    // O determinístico rejeitou a resposta candidata. Antes do fallback,
    // uma segunda chamada LLM verifica semanticamente a sustentação —
    // seguida de auditoria determinística de referências e valores
    // quantitativos. Veredito aprovado → resposta; qualquer outra
    // situação → fallback seguro homologado.
    const verdict = await validateKnowledgeAnswerSemantically({
      question,
      answer: reply.message.content,
      sources: relevantSources,
      fetcher,
      apiKey: process.env.OPENAI_API_KEY,
      model: config.model,
      requestId: relevance?.requestId,
    });
    logger.info("KnowledgeValidation", {
      requestId: relevance?.requestId ?? null,
      path: "semantic",
      outcome: verdict.outcome,
      deterministicOk: verdict.deterministicOk,
      usedSources: verdict.usedSources,
      sourceVersions: verdict.usedSources.map(i => relevantSources[i - 1]?.version ?? null),
      reason: verdict.reason,
    });
    content = verdict.outcome === "approved"
      ? safeAppointmentResponse(reply.message.content)
      : unsupportedKnowledgeFallback();
  } else {
    content = safeAppointmentResponse(reply.message.content);
  }
  return { ...reply, message: { ...reply.message, content } };
}
