"use client";

import { useMemo } from "react";
import { CalendarClock, CheckCircle2, Clock, UserCheck, XCircle, Inbox } from "lucide-react";

// ============================================================
// agenda-kanban.tsx — painel de pendências da recepção.
// SOMENTE LEITURA: os cards refletem status reais da solicitação
// e o último evento de acompanhamento. Nenhuma ação visual altera
// o status — o clique abre a ficha existente na tabela abaixo.
// ============================================================

export type KanbanStage = "PENDING" | "CONFIRMED" | "WAITING_ATTENDANCE" | "IN_ATTENDANCE" | "DONE" | "CANCELLED";

export type KanbanItem = {
  id: string;
  stage: KanbanStage;
  status: string;
  patient_id: string;
  patient_name: string | null;
  professional_id: string | null;
  specialty_id: string | null;
  slot_starts_at: string | null;
  service: string | null;
  modality: string;
  consultation_type: string | null;
  conflict_note: string | null;
  created_at: string;
  campaign: { response: string | null } | null;
  // Presente quando o cartão representa uma conversa do WhatsApp que
  // pediu atendimento humano (não uma solicitação de agendamento).
  conversation?: { sessionId: string; jid: string } | null;
};

const COLUMNS: Array<{ stage: KanbanStage; label: string; icon: typeof Clock; cls: string; dot: string }> = [
  { stage: "PENDING", label: "Aguardando confirmação", icon: Clock, cls: "border-amber-300", dot: "bg-amber-500" },
  { stage: "CONFIRMED", label: "Confirmados", icon: CheckCircle2, cls: "border-emerald-300", dot: "bg-emerald-500" },
  { stage: "WAITING_ATTENDANCE", label: "Aguardando atendimento", icon: CalendarClock, cls: "border-sky-300", dot: "bg-sky-500" },
  { stage: "IN_ATTENDANCE", label: "Em atendimento", icon: UserCheck, cls: "border-violet-300", dot: "bg-violet-500" },
  { stage: "DONE", label: "Concluídos", icon: Inbox, cls: "border-slate-300", dot: "bg-slate-400" },
  { stage: "CANCELLED", label: "Cancelados", icon: XCircle, cls: "border-red-300", dot: "bg-red-500" },
];

const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(iso));
const fmtDay = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(iso));

type Props = {
  items: KanbanItem[];
  professionalNames: Map<string, string>;
  specialtyNames: Map<string, string>;
  onOpen: (item: KanbanItem) => void;
};

export function AgendaKanban({ items, professionalNames, specialtyNames, onOpen }: Props) {
  const byStage = useMemo(() => {
    const m = new Map<KanbanStage, KanbanItem[]>();
    for (const c of COLUMNS) m.set(c.stage, []);
    for (const it of items) {
      const arr = m.get(it.stage) ?? [];
      arr.push(it);
      m.set(it.stage, arr);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        const ta = a.slot_starts_at ?? "9999";
        const tb = b.slot_starts_at ?? "9999";
        if (ta !== tb) return ta.localeCompare(tb);
        return b.created_at.localeCompare(a.created_at);
      });
    }
    return m;
  }, [items]);

  return (
    <section className="rounded-xl border bg-card p-5 space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Pendências — acompanhamento da recepção</h2>
        <p className="text-sm text-muted-foreground">
          Visão do fluxo das solicitações. Clique em um cartão para abrir a ficha e registrar o acompanhamento — as ações continuam nas regras já existentes.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        {COLUMNS.map(col => {
          const list = byStage.get(col.stage) ?? [];
          return (
            <div key={col.stage} className={`rounded-lg border-t-4 ${col.cls} bg-muted/30 p-2.5 space-y-2 min-h-40`}>
              <div className="flex items-center justify-between px-1">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <span className={`h-2 w-2 rounded-full ${col.dot}`} />
                  {col.label}
                </p>
                <span className="text-xs font-semibold text-muted-foreground">{list.length}</span>
              </div>
              {list.length === 0 ? (
                <p className="text-[11px] text-muted-foreground/60 px-1 py-3 text-center border border-dashed rounded-md">Nenhuma solicitação</p>
              ) : (
                list.map(it => {
                  const professional = it.professional_id ? professionalNames.get(it.professional_id) : null;
                  const specialty = it.specialty_id ? specialtyNames.get(it.specialty_id) : null;
                  const service = it.service ?? (it.consultation_type === "RETORNO" ? "Retorno" : it.consultation_type === "PRIMEIRA" ? "Primeira consulta" : null) ?? specialty;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => onOpen(it)}
                      className="w-full rounded-lg border bg-card px-2.5 py-2 text-left text-xs space-y-1 hover:shadow-sm hover:border-primary/40 transition-all"
                    >
                      <p className="font-medium leading-tight truncate" title={it.patient_name ?? undefined}>
                        {it.patient_name ?? "Paciente não identificado"}
                      </p>
                      <p className="text-muted-foreground leading-tight truncate" title={service ?? undefined}>
                        {service ?? "—"}
                      </p>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                        <span className="tabular-nums font-medium">
                          {it.slot_starts_at ? `${fmtDay(it.slot_starts_at)} ${fmtTime(it.slot_starts_at)}` : it.conversation ? "Agora" : "Sem horário"}
                        </span>
                        {professional && <span className="truncate">{professional}</span>}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {it.conversation && (
                          <span className="rounded bg-violet-100 px-1 py-0.5 text-[9px] font-medium text-violet-800">WhatsApp</span>
                        )}
                        {it.campaign?.response === "CONFIRMED" && (
                          <span className="rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-medium text-emerald-800">Confirmou</span>
                        )}
                        {it.campaign?.response === "CANNOT_ATTEND" && (
                          <span className="rounded bg-red-100 px-1 py-0.5 text-[9px] font-medium text-red-800">Não comparecerá</span>
                        )}
                        {it.modality === "CONVENIO" && (
                          <span className="rounded bg-sky-100 px-1 py-0.5 text-[9px] font-medium text-sky-800">Convênio</span>
                        )}
                        {it.conflict_note && (
                          <span className="rounded bg-amber-100 px-1 py-0.5 text-[9px] font-medium text-amber-800" title={it.conflict_note}>Conflito</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
