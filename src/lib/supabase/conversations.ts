import type { ConversationMessage } from "../llm/contracts";
import { clinicId, rpc, scope, store, StoreError } from "./store";
import type { KnowledgeSource } from "../knowledge/rag";

export type SavedConversation = { id: string; title: string; version: number; updated_at: string };
export type SavedMessage = ConversationMessage & { position: number; request_id: string; sources: KnowledgeSource[]; created_at: string };
export function listConversations(owner: string) {
  return store<SavedConversation[]>(`ai_conversations?${scope({ owner_id: `eq.${owner}`, select: "id,title,version,updated_at", order: "updated_at.desc", limit: "50" })}`);
}
export async function getConversation(owner: string, id: string, allowNew = false) {
  const rows = await store<SavedConversation[]>(`ai_conversations?${scope({ owner_id: `eq.${owner}`, id: `eq.${id}`, select: "id,title,version,updated_at", limit: "1" })}`);
  if (!rows[0]) {
    if (allowNew) {
      const existing = await store<Array<{ id: string }>>(`ai_conversations?${new URLSearchParams({ id: `eq.${id}`, select: "id", limit: "1" })}`);
      if (existing.length) throw new StoreError("Conversa não encontrada.", 404);
      return { conversation: null, messages: [] as SavedMessage[] };
    }
    throw new StoreError("Conversa não encontrada.", 404);
  }
  const query = new URLSearchParams({ conversation_id: `eq.${rows[0].id}`, select: "role,content,position,request_id,sources,created_at", order: "position.desc", limit: "200" });
  const messages = await store<SavedMessage[]>(`ai_messages?${query}`);
  return { conversation: rows[0], messages: messages.reverse() };
}
export function contextForReply(messages: ConversationMessage[], question: string) {
  const context = messages.slice(-22).map(({ role, content }) => ({ role, content }));
  while (context.length && context.reduce((sum, m) => sum + m.content.length, question.length) > 24000) context.splice(0, 2);
  return [...context, { role: "user" as const, content: question }];
}
export function commitTurn(owner: string, id: string, requestId: string, version: number, question: string, answer: string, sources: KnowledgeSource[]) {
  return rpc<{ conversationId: string; message: ConversationMessage; sources: KnowledgeSource[] }>("ai_commit_turn", { p_clinic: clinicId(), p_owner: owner, p_conversation: id, p_request: requestId, p_expected: version, p_user: question, p_assistant: answer, p_sources: sources });
}
