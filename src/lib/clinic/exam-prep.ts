import { selectRelevantKnowledge, type KnowledgeSource } from "../knowledge/rag";

// Trecho aprovado da base de conhecimento para preparo de exame —
// somente conteúdo verbatim de fonte relevante; nunca texto gerado.
// Retorna null quando não há fonte relevante (fallback silencioso).
export async function examPrepExcerpt(
  retrieve: ((question: string) => Promise<KnowledgeSource[]>) | null | undefined,
  serviceLabel: string | null | undefined,
): Promise<string | null> {
  if (!retrieve || !serviceLabel) return null;
  try {
    const question = `preparo ${serviceLabel}`;
    const sources = await retrieve(question);
    const relevant = selectRelevantKnowledge(question, sources, question);
    const top = relevant[0];
    if (!top?.content) return null;
    const excerpt = top.content.replace(/\s+/g, " ").trim().slice(0, 700);
    return excerpt.length >= 40 ? excerpt : null;
  } catch {
    return null;
  }
}
