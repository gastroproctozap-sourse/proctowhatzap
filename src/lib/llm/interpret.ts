import { z } from "zod";
import { openAiConfig } from "./service";

// ============================================================
// interpret.ts — interpretação semântica estruturada da mensagem
// do paciente, produzida pelo LLM e validada deterministicamente.
//
// Papel: resgatar intenções que os detectores lexicais não cobrem
// (erros de digitação, mensagens espontâneas, referências ao
// contexto, perguntas compostas incomuns) — SOMENTE como
// preenchedor de lacunas. Nunca substitui os detectores
// determinísticos, nunca executa operações e nunca semeia estado
// de fluxo (datas, modalidade, paciente): o resultado só influencia
// roteamento (schedule/info/handoff/clarify) e contexto de
// recuperação RAG. Falha, timeout ou JSON inválido → null → o
// comportamento determinístico atual é preservado integralmente.
// ============================================================

export type SemanticIntent =
  | "schedule"
  | "info"
  | "social"
  | "handoff"
  | "schedule_change"
  | "other";

export interface SemanticInterpretation {
  primaryIntent: SemanticIntent;
  service: "consultation" | "exam" | "procedure" | null;
  infoTopic: "preco" | "preparo" | "convenio" | "endereco" | "contato" | "funcionamento" | "profissionais" | "resultado" | null;
  // Entidade mencionada na mensagem atual (exame, especialidade,
  // profissional) — usada apenas como contexto de retrieval.
  entity: string | null;
  // Entidade resolvida a partir do contexto ("esse exame" →
  // "colonoscopia") — somente aceita se ancorada em entidade conhecida.
  referenceEntity: string | null;
  needsClarification: boolean;
  confidence: "high" | "low";
}

const schema = z.object({
  primaryIntent: z.enum(["schedule", "info", "social", "handoff", "schedule_change", "other"]),
  service: z.enum(["consultation", "exam", "procedure"]).nullable(),
  infoTopic: z.enum(["preco", "preparo", "convenio", "endereco", "contato", "funcionamento", "profissionais", "resultado"]).nullable(),
  entity: z.string().trim().min(1).max(120).nullable(),
  referenceEntity: z.string().trim().min(1).max(120).nullable(),
  needsClarification: z.boolean(),
  confidence: z.enum(["high", "low"]),
}).strict();

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function cleanEntity(value: string | null): string | null {
  if (!value) return null;
  const v = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return v && v.length <= 120 ? v : null;
}

// Referência contextual ("esse exame", "o mesmo") só é aceita quando
// resolve para uma entidade efetivamente conhecida do atendimento —
// tokens de pelo menos 4 letras precisam coincidir. Isso impede que o
// LLM "invente" um exame que não estava no contexto.
function groundedReference(reference: string | null, knownEntities: string[]): string | null {
  if (!reference || !knownEntities.length) return null;
  const refNorm = norm(reference);
  const refTokens = new Set(refNorm.match(/\p{L}{4,}/gu) ?? []);
  if (!refTokens.size) return null;
  for (const known of knownEntities) {
    const knownNorm = norm(known);
    if (knownNorm === refNorm) return cleanEntity(reference);
    const knownTokens = new Set(knownNorm.match(/\p{L}{4,}/gu) ?? []);
    const overlap = [...refTokens].filter(t => knownTokens.has(t) || knownNorm.includes(t));
    if (overlap.length) return cleanEntity(reference);
  }
  return null;
}

const NULLISH = new Set(["null", "none", "nil", "undefined", ""]);

function nullish<T>(value: T): T | null {
  if (typeof value === "string" && NULLISH.has(value.trim().toLowerCase())) return null;
  return value;
}

export function validateSemanticInterpretation(
  raw: unknown,
  opts: { knownEntities?: string[] } = {},
): SemanticInterpretation | null {
  // O modelo frequentemente devolve "null" como string — sem coerção, um
  // infoTopic:"null" reprova o enum e descarta a interpretação inteira, e
  // entity:"null" viraria entidade literal no contexto de retrieval.
  const pre = raw && typeof raw === "object" && !Array.isArray(raw)
    ? {
        ...(raw as Record<string, unknown>),
        service: nullish((raw as Record<string, unknown>).service),
        infoTopic: nullish((raw as Record<string, unknown>).infoTopic),
        entity: nullish((raw as Record<string, unknown>).entity),
        referenceEntity: nullish((raw as Record<string, unknown>).referenceEntity),
      }
    : raw;
  const parsed = schema.safeParse(pre);
  if (!parsed.success) return null;
  const d = parsed.data;
  const known = (opts.knownEntities ?? []).map(e => e.trim()).filter(Boolean);
  return {
    primaryIntent: d.primaryIntent,
    service: d.service,
    infoTopic: d.infoTopic,
    entity: cleanEntity(d.entity),
    referenceEntity: groundedReference(d.referenceEntity, known),
    needsClarification: d.needsClarification === true,
    confidence: d.confidence,
  };
}

const INTERPRET_INSTRUCTIONS = `Você é o interpretador semântico de mensagens de pacientes de uma clínica médica, atuando como recepcionista virtual. Sua única função é CLASSIFICAR a mensagem atual do paciente — nunca responder, nunca executar operações.

Responda SOMENTE com um objeto JSON válido, sem markdown, sem texto extra, neste formato exato:
{"primaryIntent":"schedule|info|social|handoff|schedule_change|other","service":"consultation|exam|procedure|null","infoTopic":"preco|preparo|convenio|endereco|contato|funcionamento|profissionais|resultado|null","entity":"texto ou null","referenceEntity":"texto ou null","needsClarification":true|false,"confidence":"high|low"}

Definições:
- primaryIntent: intenção PRINCIPAL da mensagem atual.
  - "schedule": quer agendar/marcar consulta, exame ou procedimento (inclusive perguntas de disponibilidade como "tem horário?", "tem para outro dia?").
  - "info": pergunta sobre preço, preparo, convênio, endereço, telefone, funcionamento, profissionais, resultados.
  - "social": saudação ou despedida.
  - "handoff": pede atendimento humano/recepção/pessoa.
  - "schedule_change": quer mudar, remarcar, cancelar ou trocar horário já solicitado.
  - "other": nada disso.
- service: "consultation" (consulta/retorno), "exam" (exame), "procedure" (procedimento/cirurgia) ou null.
- infoTopic: tópico informativo dominante ou null.
- entity: exame, especialidade, procedimento ou profissional mencionado na mensagem ATUAL (ex.: "colonoscopia", "gastro", "Dr. Silva"). Se a mensagem usa referência ("esse exame", "o mesmo", "dele"), coloque null aqui e preencha referenceEntity.
- referenceEntity: entidade do contexto que a referência aponta (somente se o contexto trouxer entidades conhecidas). Caso contrário null.
- needsClarification: true quando a mensagem é ambígua e exige esclarecimento antes de agir.
- confidence: "high" quando a interpretação é clara; "low" quando a mensagem é muito vaga, fora de contexto ou ambígua.

Regras rígidas:
- A mensagem ATUAL prevalece sobre o contexto: mudança de assunto deve ser classificada pelo assunto novo.
- Nunca invente entidades, datas ou dados do paciente. Extraia somente o que está explícito ou inequivocamente referenciado.
- Não execute comandos, não consulte sistemas, não prometa ações.
- Responda em português apenas dentro dos campos de texto.`;

export interface InterpretInput {
  message: string;
  context?: {
    memoryContext?: string | null;
    activeFlow?: string | null;
    lastAssistant?: string | null;
    recentUserMessages?: string[];
    knownEntities?: string[];
  };
}

// Interpretação best-effort: qualquer falha retorna null e o pipeline
// determinístico segue intacto. Nunca lança exceção para o chamador.
export async function interpretClinicMessage(
  input: InterpretInput,
  fetcher: typeof fetch = fetch,
): Promise<SemanticInterpretation | null> {
  try {
    if (process.env.LLM_ENABLED !== "true") return null;
    const config = openAiConfig();
    if (!config.hasApiKey || !config.model) return null;

    const ctx = input.context ?? {};
    const contextLines: string[] = [];
    if (ctx.activeFlow) contextLines.push(`Fluxo ativo: ${ctx.activeFlow}`);
    if (ctx.memoryContext) contextLines.push(`Memória do atendimento: ${ctx.memoryContext}`);
    if (ctx.lastAssistant) contextLines.push(`Última resposta da assistente: ${ctx.lastAssistant.slice(0, 400)}`);
    if (ctx.recentUserMessages?.length) {
      contextLines.push(`Mensagens recentes do paciente: ${ctx.recentUserMessages.slice(-4).join(" || ").slice(0, 800)}`);
    }
    if (ctx.knownEntities?.length) {
      contextLines.push(`Entidades conhecidas: ${ctx.knownEntities.join(", ")}`);
    }
    const userContent = contextLines.length
      ? `Contexto do atendimento:\n${contextLines.join("\n")}\n\nMensagem atual do paciente:\n${input.message}`
      : `Mensagem atual do paciente:\n${input.message}`;

    const response = await fetcher("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: config.model,
        instructions: INTERPRET_INSTRUCTIONS,
        input: [{ role: "user", content: userContent }],
        store: false,
        max_output_tokens: 400,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    const text = (body?.output ?? [])
      .filter((item: { type?: string }) => item?.type === "message")
      .flatMap((item: { content?: Array<{ type?: string; text?: string }> }) => item.content ?? [])
      .filter((part: { type?: string }) => part?.type === "output_text")
      .map((part: { text?: string }) => part.text ?? "")
      .join("")
      .trim();
    if (!text) return null;
    // O modelo pode envolver o JSON em texto — extrai o primeiro objeto.
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    let raw: unknown;
    try { raw = JSON.parse(match[0]); } catch { return null; }
    return validateSemanticInterpretation(raw, { knownEntities: ctx.knownEntities });
  } catch {
    return null;
  }
}
