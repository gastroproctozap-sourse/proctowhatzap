"use client";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BookOpen, RefreshCw } from "lucide-react";
type Document = { id: string; current_version: number; title: string; content: string; source: string; active: boolean; updated_at: string };
export default function KnowledgePage() {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [configured, setConfigured] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState<Document | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [source, setSource] = useState("");
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    const response = await fetch("/api/knowledge", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    setDocuments(data.documents); setConfigured(data.configured); setCanEdit(data.canEdit);
  }, []);
  const refresh = useCallback(async () => { setBusy(true); setError(""); try { await load(); } catch(e) { setError((e as Error).message); } finally { setBusy(false); } }, [load]);
  useEffect(() => { void refresh(); }, [refresh]);
  function edit(document: Document | null) { setEditing(document); setTitle(document?.title || ""); setContent(document?.content || ""); setSource(document?.source || ""); setApproved(false); setMessage(""); }
  async function publish() {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/knowledge", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: editing?.id || crypto.randomUUID(), expectedVersion: editing?.current_version || 0, title, content, source, approved }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      edit(null); setMessage(`Versão ${data.version} publicada. O conteúdo já pode ser encontrado nas próximas perguntas.`); await load();
    } catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function deactivate(document: Document) {
    setBusy(true); setError(""); setMessage("");
    try { const response = await fetch(`/api/knowledge?id=${document.id}`, { method: "DELETE" }); const result = await response.json(); if (!response.ok) throw new Error(result.error); setMessage("Conteúdo desativado para novas buscas. As versões anteriores permanecem no histórico."); await load(); }
    catch(e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <div className="mx-auto max-w-6xl space-y-5"><header className="flex flex-wrap justify-between gap-3"><div><h1 className="flex items-center gap-2 text-2xl font-semibold"><BookOpen />Base de conhecimento</h1><p className="text-sm text-muted-foreground mt-1">Informações aprovadas para as respostas da assistente</p></div><Button variant="outline" onClick={refresh} disabled={busy}><RefreshCw className="h-4 w-4 mr-2" />Atualizar</Button></header>
    <div className="rounded-xl border bg-card p-4 text-sm"><p>Cadastre informações da clínica e orientações revisadas sobre procedimentos e preparos. Cada publicação gera uma versão e atualiza a busca da assistente.</p><p className="mt-2">Nesta fase, use dados fictícios. Somente administradores podem publicar ou desativar conteúdo.</p></div>
    {!configured && <p className="rounded-lg border border-amber-400 p-4 text-sm">Supabase ainda não configurado. Siga docs/SUPABASE_SETUP.md para preparar o projeto e executar a migração.</p>}
    {error && <p role="alert" className="rounded-lg border border-red-400 p-3 text-red-600">{error}</p>}{message && <p role="status" className="rounded-lg border border-green-500 p-3 text-green-700">{message}</p>}
    <div className="grid gap-5 lg:grid-cols-2"><section className="rounded-xl border bg-card p-5 space-y-3"><h2 className="text-lg font-semibold">Conteúdos publicados</h2>{!documents.length && <p className="text-sm text-muted-foreground">Nenhum conteúdo publicado.</p>}{documents.map(document => <article key={document.id} className="rounded-lg border p-4 space-y-2"><h3 className="font-semibold">{document.title}</h3><p className="text-xs text-muted-foreground">Versão {document.current_version} · {document.active ? "Ativo" : "Desativado"} · {new Date(document.updated_at).toLocaleString("pt-BR")}</p><p className="text-sm">Origem: {document.source}</p><p className="text-sm whitespace-pre-wrap line-clamp-4">{document.content}</p>{canEdit && <div className="flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => edit(document)}>Editar / nova versão</Button><Button size="sm" variant="ghost" disabled={busy || !document.active} onClick={() => deactivate(document)}>Desativar</Button></div>}</article>)}</section>
    <section className="rounded-xl border bg-card p-5 space-y-4"><div className="flex items-center justify-between"><h2 className="text-lg font-semibold">{editing ? `Atualizar versão ${editing.current_version}` : "Novo conteúdo"}</h2>{editing && <Button size="sm" variant="ghost" onClick={() => edit(null)} disabled={busy}>Cancelar edição</Button>}</div><form onSubmit={e => { e.preventDefault(); void publish(); }} className="space-y-4"><label className="block text-sm">Título<Input value={title} maxLength={160} onChange={e => setTitle(e.target.value)} disabled={!canEdit || busy} placeholder="Ex.: Atendimento e endereço — demonstração" /></label><label className="block text-sm">Origem / referência<Input value={source} maxLength={300} onChange={e => setSource(e.target.value)} disabled={!canEdit || busy} placeholder="Ex.: Manual da recepção, revisão 2026-11" /></label><label className="block text-sm">Conteúdo<textarea className="mt-1 min-h-64 w-full rounded-md border bg-background p-3" value={content} maxLength={20000} onChange={e => setContent(e.target.value)} disabled={!canEdit || busy} placeholder="Cole o conteúdo revisado. Inclua a que procedimento e público ele se aplica." /></label><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={approved} onChange={e => setApproved(e.target.checked)} disabled={!canEdit || busy} />Revisei este conteúdo e autorizo seu uso pela assistente.</label><Button disabled={busy || !configured || !canEdit || !approved || content.trim().length < 20 || title.trim().length < 3 || source.trim().length < 3}>{busy ? "Processando…" : "Publicar e atualizar busca"}</Button><p className="text-xs text-muted-foreground">Publicar gera embeddings pela OpenAI e usa a conta de API configurada. Atualizações preservam as versões anteriores.</p></form></section></div></div>;
}
