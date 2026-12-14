"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RefreshCw, Send, Eye, ListChecks, History } from "lucide-react";

// ============================================================
// campaigns-panel.tsx — Transmissão em massa: Campanha consulta e
// Campanha Exames (modo automático e manual).
// ============================================================

type CampaignConfig = {
  leadMinutes: number;
  windowStart: string;
  windowEnd: string;
  weekdays: number[];
  minIntervalSeconds: number;
  maxPerHour: number;
  maxAttempts: number;
  failurePolicy: "retry" | "skip";
};

type CampaignMetrics = {
  eligible: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
  responded: number;
  cannotAttend: number;
};

type Campaign = {
  id: string | null;
  kind: "CONSULTA" | "EXAMES";
  name: string;
  mode: "AUTO" | "MANUAL";
  enabled: boolean;
  sessionId: string | null;
  config: CampaignConfig;
  metrics: CampaignMetrics;
  updatedAt: string | null;
};

type EligibleItem = {
  appointmentKey: string;
  patientName: string | null;
  phoneDigits: string | null;
  scheduledFor: string | null;
  serviceLabel: string | null;
  professionalId: string | null;
  professionalName: string | null;
  source: string;
};

type Recipient = {
  id: string;
  patientName: string | null;
  jid: string | null;
  appointmentKey: string;
  scheduledFor: string | null;
  serviceLabel: string | null;
  status: string;
  response: string | null;
  attempts: number;
  sentAt: string | null;
  lastError: string | null;
  messageText: string | null;
};

type SessionOption = { sessionId: string; label: string };

const WEEKDAYS = [
  { d: 1, label: "Seg" }, { d: 2, label: "Ter" }, { d: 3, label: "Qua" },
  { d: 4, label: "Qui" }, { d: 5, label: "Sex" }, { d: 6, label: "Sáb" },
];

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pendente", QUEUED: "Na fila", SENT: "Enviada", FAILED: "Falha",
  SKIPPED: "Ignorada", RESPONDED: "Respondida",
};
const RESPONSE_LABEL: Record<string, string> = {
  CONFIRMED: "Confirmou", CANNOT_ATTEND: "Não poderá", RESCHEDULE: "Quer remarcar",
  HUMAN: "Pediu humano", OTHER: "Outro",
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

function fmtDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function CampaignCard({ campaign, sessions, onSaved }: {
  campaign: Campaign;
  sessions: SessionOption[];
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Campaign>(campaign);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [eligible, setEligible] = useState<EligibleItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [timeFilter, setTimeFilter] = useState("");
  const [professionalFilter, setProfessionalFilter] = useState("");
  const [useCustomMessage, setUseCustomMessage] = useState(false);
  const [customMessage, setCustomMessage] = useState("");
  const [preview, setPreview] = useState<{ key: string; text: string } | null>(null);
  const [history, setHistory] = useState<{ recipients: Recipient[] } | null>(null);

  useEffect(() => { setDraft(campaign); }, [campaign]);

  const cfg = draft.config;
  const setCfg = (patch: Partial<CampaignConfig>) =>
    setDraft(d => ({ ...d, config: { ...d.config, ...patch } }));

  const save = async () => {
    setBusy("save"); setMessage("");
    try {
      await api("/api/clinic/campaigns", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: draft.kind,
          mode: draft.mode,
          enabled: draft.enabled,
          sessionId: draft.sessionId,
          config: cfg,
        }),
      });
      setMessage("Configuração salva.");
      onSaved();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Falha ao salvar.");
    } finally { setBusy(null); }
  };

  const action = async (act: string, extra: Record<string, unknown> = {}) => {
    setBusy(act); setMessage("");
    try {
      const res = await api<Record<string, unknown>>("/api/clinic/campaigns/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: act, kind: draft.kind, ...extra }),
      });
      if (act === "eligible") setEligible((res.items as EligibleItem[]) ?? []);
      if (act === "queue") {
        setMessage(`${res.collected ?? 0} destinatário(s) na fila.`);
        setSelected(new Set());
        onSaved();
      }
      if (act === "send") {
        setMessage(`${res.sent ?? 0} enviada(s), ${res.failed ?? 0} falha(s), ${res.skipped ?? 0} ignorada(s).`);
        onSaved();
      }
      return res;
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Falha na ação.");
      return null;
    } finally { setBusy(null); }
  };

  const loadEligible = () => action("eligible");

  const loadHistory = async () => {
    setBusy("history");
    try {
      const res = await api<{ recipients: Recipient[] }>(`/api/clinic/campaigns/history?kind=${draft.kind}`);
      setHistory(res);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Falha ao carregar histórico.");
    } finally { setBusy(null); }
  };

  const showPreview = async (key: string) => {
    setBusy(`preview-${key}`);
    try {
      const res = await api<{ message: string }>("/api/clinic/campaigns/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "preview", kind: draft.kind, appointmentKey: key,
          customMessage: useCustomMessage && customMessage.trim() ? customMessage.trim() : undefined,
        }),
      });
      setPreview({ key, text: res.message });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Falha ao gerar prévia.");
    } finally { setBusy(null); }
  };

  const professionals = useMemo(() => {
    if (!eligible) return [] as Array<{ key: string; label: string }>;
    const map = new Map<string, string>();
    for (const i of eligible) {
      const key = i.professionalId ?? `name:${i.professionalName ?? ""}`;
      if (!map.has(key)) map.set(key, i.professionalName ?? "Sem profissional");
    }
    return [...map.entries()].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [eligible]);

  const filtered = useMemo(() => {
    if (!eligible) return [];
    const q = filter.trim().toLowerCase();
    return eligible.filter(i => {
      if (q && !(i.patientName ?? "").toLowerCase().includes(q) && !(i.phoneDigits ?? "").includes(q)) return false;
      if (professionalFilter) {
        const key = i.professionalId ?? `name:${i.professionalName ?? ""}`;
        if (key !== professionalFilter) return false;
      }
      if (dateFilter || dateTo) {
        const d = i.scheduledFor ? new Date(i.scheduledFor).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) : "";
        if (!d) return false;
        if (dateFilter && d < dateFilter) return false;
        if (dateTo && d > dateTo) return false;
      }
      if (timeFilter) {
        if (!i.scheduledFor) return false;
        const t = new Date(i.scheduledFor).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false });
        if (t !== timeFilter) return false;
      }
      return true;
    });
  }, [eligible, filter, professionalFilter, dateFilter, dateTo, timeFilter]);

  const toggle = (key: string) => setSelected(s => {
    const n = new Set(s);
    if (n.has(key)) n.delete(key); else n.add(key);
    return n;
  });
  const toggleAll = () => setSelected(s =>
    s.size === filtered.length ? new Set() : new Set(filtered.map(i => i.appointmentKey)));

  const queueSelected = async () => {
    if (!selected.size) { setMessage("Selecione ao menos um paciente."); return; }
    if (useCustomMessage && !customMessage.trim()) { setMessage("Escreva a mensagem de alerta ou desmarque 'mensagem personalizada'."); return; }
    if (!window.confirm(`Confirmar o enfileiramento de ${selected.size} mensagem(ns) da ${draft.name}?`)) return;
    await action("queue", {
      appointmentKeys: [...selected],
      customMessage: useCustomMessage ? customMessage.trim() : undefined,
    });
  };

  const sendNow = async () => {
    if (!window.confirm(`CONFIRMAR DISPARO da ${draft.name}? As mensagens serão enviadas agora pelo WhatsApp.`)) return;
    await action("send");
  };

  const resendRecipient = async (id: string, patientName: string | null) => {
    if (!window.confirm(`Reenfileirar lembrete para ${patientName ?? "o paciente"}? A mensagem será regenerada e entrará na fila — use "Disparar agora" para enviar.`)) return;
    const res = await action("resend", { recipientId: id });
    if (res?.ok) loadHistory();
  };

  return (
    <div className="rounded-lg border bg-card p-5 space-y-5">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold">{draft.name}</h2>
          <p className="text-sm text-muted-foreground">
            {draft.enabled ? "Ativa" : "Inativa"} · {draft.mode === "AUTO" ? "Automática" : "Manual"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm flex items-center gap-2">
            <input type="checkbox" checked={draft.enabled} onChange={e => setDraft(d => ({ ...d, enabled: e.target.checked }))} />
            Campanha ativa
          </label>
          <select
            className="border rounded px-2 py-1 text-sm bg-background"
            value={draft.mode}
            onChange={e => setDraft(d => ({ ...d, mode: e.target.value as Campaign["mode"] }))}
          >
            <option value="MANUAL">Manual</option>
            <option value="AUTO">Automática</option>
          </select>
        </div>
      </div>

      {/* Métricas */}
      <div className="grid grid-cols-3 md:grid-cols-7 gap-2 text-center">
        {[
          ["Elegíveis", draft.metrics.eligible],
          ["Na fila", draft.metrics.pending],
          ["Enviadas", draft.metrics.sent],
          ["Falhas", draft.metrics.failed],
          ["Ignoradas", draft.metrics.skipped],
          ["Confirmaram", draft.metrics.responded],
          ["Não poderão", draft.metrics.cannotAttend],
        ].map(([label, v]) => (
          <div key={label} className="rounded border p-2">
            <div className="text-xl font-semibold">{v}</div>
            <div className="text-xs text-muted-foreground">{label}</div>
          </div>
        ))}
      </div>

      {/* Configurações */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Sessão WhatsApp</span>
          <select
            className="w-full border rounded px-2 py-1.5 text-sm bg-background"
            value={draft.sessionId ?? ""}
            onChange={e => setDraft(d => ({ ...d, sessionId: e.target.value || null }))}
          >
            <option value="">— selecione —</option>
            {sessions.map(s => <option key={s.sessionId} value={s.sessionId}>{s.label}</option>)}
          </select>
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Antecedência (horas)</span>
          <Input type="number" min={0.25} step={0.25} value={cfg.leadMinutes / 60}
            onChange={e => setCfg({ leadMinutes: Math.round(Number(e.target.value) * 60) })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Início da janela</span>
          <Input type="time" value={cfg.windowStart} onChange={e => setCfg({ windowStart: e.target.value })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Fim da janela</span>
          <Input type="time" value={cfg.windowEnd} onChange={e => setCfg({ windowEnd: e.target.value })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Intervalo entre envios (s)</span>
          <Input type="number" min={1} value={cfg.minIntervalSeconds} onChange={e => setCfg({ minIntervalSeconds: Number(e.target.value) })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Máx. por hora</span>
          <Input type="number" min={1} value={cfg.maxPerHour} onChange={e => setCfg({ maxPerHour: Number(e.target.value) })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Máx. tentativas</span>
          <Input type="number" min={1} max={10} value={cfg.maxAttempts} onChange={e => setCfg({ maxAttempts: Number(e.target.value) })} />
        </label>
        <label className="text-sm space-y-1">
          <span className="text-muted-foreground">Em caso de falha</span>
          <select className="w-full border rounded px-2 py-1.5 text-sm bg-background" value={cfg.failurePolicy}
            onChange={e => setCfg({ failurePolicy: e.target.value as CampaignConfig["failurePolicy"] })}>
            <option value="retry">Tentar novamente</option>
            <option value="skip">Ignorar destinatário</option>
          </select>
        </label>
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <span className="text-sm text-muted-foreground">Dias permitidos:</span>
        {WEEKDAYS.map(w => (
          <label key={w.d} className="text-sm flex items-center gap-1">
            <input type="checkbox" checked={cfg.weekdays.includes(w.d)}
              onChange={e => setCfg({
                weekdays: e.target.checked
                  ? [...cfg.weekdays, w.d].sort()
                  : cfg.weekdays.filter(d => d !== w.d),
              })} />
            {w.label}
          </label>
        ))}
        <Button size="sm" onClick={save} disabled={busy === "save"}>Salvar configuração</Button>
        {message && <span className="text-sm text-muted-foreground">{message}</span>}
      </div>

      {/* Seleção manual — pacientes confirmados pela recepção */}
      <div className="border-t pt-4 space-y-3">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="font-medium">Destinatários — pacientes confirmados</h3>
          <Button size="sm" variant="outline" onClick={loadEligible} disabled={busy === "eligible"}>
            <ListChecks className="h-4 w-4 mr-1" /> Carregar confirmados
          </Button>
          {eligible && (
            <>
              <Input className="w-48" placeholder="Buscar por nome ou telefone" value={filter} onChange={e => setFilter(e.target.value)} />
              <select
                className="border rounded px-2 py-1.5 text-sm bg-background"
                value={professionalFilter}
                onChange={e => setProfessionalFilter(e.target.value)}
              >
                <option value="">Todos os profissionais</option>
                {professionals.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
              <Input className="w-36" type="date" title="Data inicial" value={dateFilter} onChange={e => setDateFilter(e.target.value)} />
              <span className="text-sm text-muted-foreground">até</span>
              <Input className="w-36" type="date" title="Data final" value={dateTo} onChange={e => setDateTo(e.target.value)} />
              <Input className="w-24" type="time" title="Hora do agendamento" value={timeFilter} onChange={e => setTimeFilter(e.target.value)} />
              <span className="text-sm text-muted-foreground">{filtered.length} de {eligible.length}</span>
              <Button size="sm" variant="outline" onClick={toggleAll}>
                {selected.size === filtered.length && filtered.length ? "Desmarcar todos" : "Selecionar todos filtrados"}
              </Button>
              <Button size="sm" onClick={queueSelected} disabled={busy === "queue" || !selected.size}>
                Enfileirar selecionados ({selected.size})
              </Button>
              <Button size="sm" variant="destructive" onClick={sendNow} disabled={busy === "send"}>
                <Send className="h-4 w-4 mr-1" /> Disparar agora
              </Button>
            </>
          )}
        </div>

        {/* Mensagem de alerta personalizada */}
        {eligible && (
          <div className="rounded border p-3 space-y-2">
            <label className="text-sm flex items-center gap-2">
              <input type="checkbox" checked={useCustomMessage} onChange={e => setUseCustomMessage(e.target.checked)} />
              <span className="font-medium">Enviar alerta personalizado</span>
              <span className="text-muted-foreground">— substitui o lembrete padrão (ex.: aviso sobre consulta ou exame)</span>
            </label>
            {useCustomMessage && (
              <>
                <textarea
                  className="w-full border rounded px-3 py-2 text-sm bg-background min-h-[80px]"
                  placeholder={"Ex.: Alerta: {nome}, seu exame {servico} está marcado para {data} às {hora} com {profissional}. Se precisar remarcar, responda por aqui."}
                  value={customMessage}
                  onChange={e => setCustomMessage(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Placeholders: {"{nome}"}, {"{primeiro_nome}"}, {"{servico}"}, {"{profissional}"}, {"{data}"}, {"{hora}"}.
                  Use o ícone de olho na linha do paciente para pré-visualizar a mensagem renderizada.
                </p>
              </>
            )}
          </div>
        )}

        {/* Resumo dos selecionados — nome e telefone */}
        {selected.size > 0 && (
          <div className="rounded border bg-muted/40 p-2 text-sm">
            <span className="font-medium">{selected.size} selecionado(s): </span>
            <span className="text-muted-foreground">
              {eligible?.filter(i => selected.has(i.appointmentKey))
                .map(i => `${i.patientName ?? "—"} (${i.phoneDigits ?? "s/ telefone"})`)
                .join(" · ")}
            </span>
          </div>
        )}

        {eligible && (
          <div className="max-h-80 overflow-auto rounded border">
            <table className="w-full text-sm">
              <thead className="bg-muted sticky top-0">
                <tr>
                  <th className="p-2 w-8"></th>
                  <th className="p-2 text-left">Paciente</th>
                  <th className="p-2 text-left">Telefone</th>
                  <th className="p-2 text-left">Agendamento</th>
                  <th className="p-2 text-left">Serviço</th>
                  <th className="p-2 text-left">Profissional</th>
                  <th className="p-2 text-left">Origem</th>
                  <th className="p-2"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(i => (
                  <tr key={i.appointmentKey} className="border-t">
                    <td className="p-2"><input type="checkbox" checked={selected.has(i.appointmentKey)} onChange={() => toggle(i.appointmentKey)} /></td>
                    <td className="p-2">{i.patientName ?? "—"}</td>
                    <td className="p-2">{i.phoneDigits ?? "—"}</td>
                    <td className="p-2">{fmtDate(i.scheduledFor)}</td>
                    <td className="p-2">{i.serviceLabel ?? "—"}</td>
                    <td className="p-2">{i.professionalName ?? "—"}</td>
                    <td className="p-2">{i.source === "XCLINIC" ? "XClinic" : "WA-AKG"}</td>
                    <td className="p-2">
                      <Button size="sm" variant="ghost" onClick={() => showPreview(i.appointmentKey)} disabled={busy === `preview-${i.appointmentKey}`}>
                        <Eye className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
                {!filtered.length && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">Nenhum paciente confirmado.</td></tr>}
              </tbody>
            </table>
          </div>
        )}

        {preview && (
          <div className="rounded border bg-muted/50 p-3 text-sm whitespace-pre-wrap">
            <div className="font-medium mb-1">Prévia da mensagem</div>
            {preview.text}
            <Button size="sm" variant="ghost" className="ml-2" onClick={() => setPreview(null)}>Fechar</Button>
          </div>
        )}
      </div>

      {/* Histórico */}
      <div className="border-t pt-4 space-y-2">
        <div className="flex items-center gap-2">
          <h3 className="font-medium">Histórico de envios</h3>
          <Button size="sm" variant="outline" onClick={loadHistory} disabled={busy === "history"}>
            <History className="h-4 w-4 mr-1" /> Carregar
          </Button>
          <RefreshCw className="h-4 w-4 text-muted-foreground" />
        </div>
        {history && (
          <div className="max-h-72 overflow-auto rounded border">
            <table className="w-full text-sm">
              <thead className="bg-muted sticky top-0">
                <tr>
                  <th className="p-2 text-left">Paciente</th>
                  <th className="p-2 text-left">Agendamento</th>
                  <th className="p-2 text-left">Status</th>
                  <th className="p-2 text-left">Resposta</th>
                  <th className="p-2 text-left">Enviado em</th>
                  <th className="p-2 text-left">Ações</th>
                </tr>
              </thead>
              <tbody>
                {history.recipients.map(r => (
                  <tr key={r.id} className="border-t">
                    <td className="p-2">{r.patientName ?? "—"}</td>
                    <td className="p-2">{fmtDate(r.scheduledFor)}</td>
                    <td className="p-2">{STATUS_LABEL[r.status] ?? r.status}{r.lastError ? ` (${r.lastError})` : ""}</td>
                    <td className="p-2">{r.response ? (RESPONSE_LABEL[r.response] ?? r.response) : "—"}</td>
                    <td className="p-2">{fmtDate(r.sentAt)}</td>
                    <td className="p-2">
                      {(r.status === "SENT" || r.status === "FAILED") && (
                        <Button size="sm" variant="outline" disabled={busy === "resend"}
                          onClick={() => resendRecipient(r.id, r.patientName)}>
                          Reenviar
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
                {!history.recipients.length && <tr><td colSpan={6} className="p-4 text-center text-muted-foreground">Nenhum envio registrado.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function CampaignsPanel() {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [sessions, setSessions] = useState<SessionOption[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await api<{ campaigns: Campaign[] }>("/api/clinic/campaigns");
      setCampaigns(res.campaigns);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao carregar campanhas.");
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const res = await api<{ data?: Array<Record<string, unknown>> }>("/api/sessions");
      const list = Array.isArray(res.data) ? res.data : [];
      setSessions(list.map(s => ({
        sessionId: String(s.sessionId ?? s.id ?? ""),
        label: String(s.sessionName ?? s.name ?? s.phoneNumber ?? s.sessionId ?? s.id ?? ""),
      })).filter(s => s.sessionId));
    } catch { /* seletor de sessão fica vazio */ }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => { void load(); void loadSessions(); }, 0);
    return () => clearTimeout(t);
  }, [load, loadSessions]);

  if (error) return <div className="p-6 text-destructive">{error}</div>;
  if (!campaigns) return <div className="p-6 text-muted-foreground">Carregando campanhas…</div>;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Transmissão em massa</h1>
        <p className="text-sm text-muted-foreground">
          Lembretes automáticos e disparos manuais para pacientes com consultas e exames confirmados.
          As respostas dos pacientes são registradas e nunca alteram agendamentos no XClinic.
        </p>
      </div>
      {campaigns.map(c => (
        <CampaignCard key={c.kind} campaign={c} sessions={sessions} onSaved={load} />
      ))}
    </div>
  );
}
