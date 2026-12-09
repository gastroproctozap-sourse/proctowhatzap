"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, RefreshCw, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ConversationMessage } from "@/lib/llm/contracts";
import type { KnowledgeSource } from "@/lib/knowledge/rag";
import type { PublicIdentity } from "@/lib/clinic/identification";

type Status = { enabled: boolean; provider: "openai"; model: string; hasApiKey: boolean; fallbackProvider: null; configured: boolean; persistentHistory: boolean; ragEnabled: boolean };
type ChatMessage = ConversationMessage & { sources?: KnowledgeSource[] };
type SavedConversation = { id: string; title: string; updated_at: string };

export default function AssistantPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState("");
  const [conversations, setConversations] = useState<SavedConversation[]>([]);
  const [identification, setIdentification] = useState<PublicIdentity | null>(null);
  const retry = useRef<{ id: string; text: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const refreshHistory = useCallback(async () => {
    const response = await fetch("/api/conversations", { cache: "no-store" });
    const data = await response.json(); if (!response.ok) throw new Error(data.error);
    setConversations(data.conversations || []);
  }, []);
  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/llm", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setStatus(data);
      if (data.persistentHistory) await refreshHistory();
    } catch (e) { setStatus(null); setError((e as Error).message || "Não foi possível verificar a configuração."); }
    finally { setLoading(false); }
  }, [refreshHistory]);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [messages, busy]);
  async function openConversation(id: string) {
    if (!id) return;
    setBusy(true); setError("");
    try { const response = await fetch(`/api/conversations?id=${id}`, { cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error); setConversationId(id); setMessages(data.messages); setIdentification(data.identification || null); setDraft(""); retry.current = null; }
    catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function send() {
    const content = draft.trim();
    if (!content || busy || !status?.configured) return;
    const history = [...messages, { role: "user" as const, content }];
    const id = conversationId || crypto.randomUUID();
    if (status.persistentHistory) setConversationId(id);
    const requestId = retry.current?.text === content ? retry.current.id : crypto.randomUUID();
    retry.current = { id: requestId, text: content };
    setMessages(history); setDraft(""); setBusy(true); setError("");
    try {
      const payload = status.persistentHistory ? { conversationId: id, requestId, message: content } : { messages: history.map(({ role, content }) => ({ role, content })) };
      const response = await fetch("/api/llm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMessages([...history.slice(0, -1), { role: "user", content: data.userDisplay || content }, { ...data.message, sources: data.sources || [] }]);
      setIdentification(data.identification || null);
      retry.current = null;
      if (status.persistentHistory) { void refreshHistory().catch(e => setError(`Resposta salva, mas não foi possível atualizar a lista: ${(e as Error).message}`)); }
    } catch (e) { setMessages(history.slice(0, -1)); setDraft(content); setError((e as Error).message || "Não foi possível obter a resposta."); }
    finally { setBusy(false); }
  }
  const limit = !status?.persistentHistory && messages.length >= 24;
  return <div className="mx-auto max-w-5xl space-y-5">
    <header className="flex flex-wrap justify-between items-center gap-3"><div><h1 className="flex items-center gap-2 text-2xl font-semibold"><Bot />Assistente da clínica</h1><p className="mt-1 text-sm text-muted-foreground">Conversa, histórico e conhecimento da clínica</p></div><Button variant="outline" onClick={refresh} disabled={busy || loading}><RefreshCw className="mr-2 h-4 w-4" />Verificar serviço</Button></header>
    <div className="rounded-xl border bg-card p-4 text-sm space-y-2"><p><strong>Use apenas informações fictícias neste teste.</strong> A identificação consulta exclusivamente o cadastro demo, sem validar identidade automaticamente. Horários públicos podem ser consultados; a marcação continua com o atendente.</p><p>{status?.persistentHistory ? "Histórico configurado no Supabase. As respostas usam os conteúdos ativos da base de conhecimento e mostram os trechos recuperados." : "Supabase ainda não configurado: o contexto fica apenas nesta página e será perdido ao recarregar ou sair. A identificação exige histórico autenticado."}</p><p>Dados recebidos durante a identificação são protegidos antes de salvar e não são enviados ao modelo ou à busca RAG. O WhatsApp ainda não está conectado a este serviço.</p></div>
    {identification && <div role="status" className="rounded-lg border border-amber-400 p-4 text-sm"><strong>Identidade pendente de validação pela recepção</strong><p>Nome: {identification.collected.fullName ? "recebido" : "pendente"} · Nascimento: {identification.collected.birthDate ? "recebido" : "pendente"} · Contato: {identification.collected.phone ? "recebido" : "pendente"} · CPF: {identification.collected.cpf ? "recebido" : "pendente"}</p>{identification.lookup === "technical_error" && <p>Pesquisa indisponível por erro técnico; cadastro não determinado.</p>}<p>Nenhum cadastro foi associado. Nenhum agendamento foi confirmado pela IA.</p></div>}
    <section className="rounded-xl border bg-card p-4 space-y-2" aria-label="Situação do serviço de IA"><div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${status?.configured ? "bg-green-500" : "bg-amber-500"}`} /><strong>{loading ? "Verificando configuração…" : status?.configured ? "Configuração pronta para testar" : "Configuração pendente"}</strong></div>{status && <p className="text-sm text-muted-foreground">Provedor: OpenAI · Modelo: {status.model || "não definido"} · Chave/modelo: {status.hasApiKey && status.model ? "configurados" : "não configurados"} · Fallback: nenhum · Serviço: {status.enabled ? "habilitado" : "desabilitado"}</p>}
    {!loading && status && !status.configured && <p className="text-sm">Defina no servidor LLM_ENABLED, OPENAI_API_KEY e OPENAI_MODEL (ou LLM_MODEL quando LLM_PROVIDER não estiver definido como groq), conforme docs/LLM_SETUP.md, e reinicie o app. As chaves não devem ser enviadas nesta conversa de teste.</p>}</section>
    {error && <p role="alert" className="rounded-lg border border-red-400 p-3 text-sm text-red-600">{error}</p>}
    {status?.persistentHistory && <label className="block text-sm font-medium">Retomar conversa salva<select className="mt-2 w-full rounded-md border bg-background p-2" value={conversations.some(c => c.id === conversationId) ? conversationId : ""} disabled={busy} onChange={e => openConversation(e.target.value)}><option value="">Selecione uma conversa</option>{conversations.map(c => <option key={c.id} value={c.id}>{c.title} · {new Date(c.updated_at).toLocaleString("pt-BR")}</option>)}</select><span className="text-xs text-muted-foreground font-normal">São exibidas as 50 conversas mais recentes do seu usuário e até 200 mensagens por conversa.</span></label>}
    <section className="rounded-xl border bg-card overflow-hidden"><div className="flex items-center justify-between border-b p-4"><h2 className="font-semibold">Conversa de teste</h2><Button size="sm" variant="ghost" disabled={busy || !messages.length} onClick={() => { setMessages([]); setIdentification(null); setConversationId(""); setDraft(""); setError(""); retry.current = null; }}><Trash2 className="mr-2 h-4 w-4" />Nova conversa</Button></div>
    <div className="h-[400px] overflow-y-auto space-y-4 p-4" role="log" aria-label="Mensagens da conversa" aria-live="polite">
    {!messages.length && <div className="py-10 text-center text-muted-foreground space-y-3"><Bot className="mx-auto h-10 w-10" /><p>Teste como a assistente acolhe e orienta o paciente.</p><div className="flex flex-wrap justify-center gap-2">{["Olá, quero marcar um exame.", "Qual é o preparo para ultrassonografia?", "Quero falar com um atendente."].map(text => <Button key={text} size="sm" variant="outline" onClick={() => setDraft(text)} disabled={busy}>{text}</Button>)}</div></div>}
    {messages.map((message, index) => <div key={index} className={`flex ${message.role === "user" ? "justify-end" : "justify-start"}`}><div className={`max-w-[90%] rounded-xl p-3 text-sm ${message.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"}`}><p className="mb-1 text-xs font-semibold">{message.role === "user" ? "Paciente (teste)" : "Assistente virtual"}</p><p className="whitespace-pre-wrap break-words">{message.content}</p>{Boolean(message.sources?.length) && <details className="mt-3 border-t pt-2 text-xs"><summary className="cursor-pointer">Fontes recuperadas para esta resposta</summary>{message.sources!.map((s, i) => <div key={`${s.document_id}-${i}`} className="mt-2"><strong>[{i + 1}] {s.title} · v{s.version}</strong><p>Origem: {s.source}</p><p className="whitespace-pre-wrap">{s.content}</p></div>)}</details>}</div></div>)}
    {busy && <p className="text-sm text-muted-foreground" role="status">A assistente está respondendo…</p>}<div ref={end} /></div>
    <form className="border-t p-4 space-y-3" onSubmit={e => { e.preventDefault(); void send(); }}><label htmlFor="llm-message" className="text-sm font-medium">Mensagem do paciente</label><textarea id="llm-message" className="w-full min-h-24 rounded-lg border bg-background p-3 text-sm" placeholder="Digite uma mensagem fictícia…" maxLength={4000} value={draft} onChange={e => setDraft(e.target.value)} disabled={busy || !status?.configured || limit} /><div className="flex flex-wrap justify-between items-center gap-3"><p className="text-xs text-muted-foreground">{limit ? "Limite do teste atingido. Inicie uma nova conversa." : "A marcação final continua com o atendente."}</p><Button disabled={busy || !status?.configured || !draft.trim() || limit}><Send className="mr-2 h-4 w-4" />{busy ? "Aguardando…" : "Enviar mensagem"}</Button></div></form></section>
  </div>;
}
