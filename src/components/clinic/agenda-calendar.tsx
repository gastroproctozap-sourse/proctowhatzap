"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

// ============================================================
// agenda-calendar.tsx — visualização Dia/Semana/Mês da agenda
// operacional. Somente leitura: cartões derivam dos mesmos dados
// enriquecidos de /api/clinic/mirror (slots + appointments +
// solicitações pendentes). Nenhuma regra de negócio aqui.
// ============================================================

export type CalSlot = {
  id: string;
  source: string;
  service: string | null;
  starts_at: string;
  ends_at: string | null;
  status: string;
  professional_id: string | null;
  specialty_id: string | null;
  effective_specialty_id?: string | null;
  effective_kind?: string | null;
  appointment?: { status: string; patient: { full_name: string; phone: string | null; document: string | null } | null } | null;
  pending_requests?: number;
  pending_request_details?: Array<{ id: string; patient_name: string | null; protocol: string }>;
};

export type CalMonthDay = {
  date: string;
  confirmed: Array<{ time: string; label: string; status: string }>;
  confirmedMore: number;
  pending: number;
  cancelled: number;
};

export type CalView = "day" | "week" | "month";

type Props = {
  view: CalView;
  anchorDate: string; // YYYY-MM-DD (America/Sao_Paulo)
  slots: CalSlot[];   // slots enriquecidos da janela (dia/semana)
  monthDays: CalMonthDay[];
  professionalNames: Map<string, string>;
  professionals: Array<{ id: string; name: string }>;
  filters: {
    specialtyId: string;
    slotStatus: string;
    slotSource: string;
  };
  onNavigate: (date: string) => void;
  onViewChange: (view: CalView) => void;
};

const SLOT_STATUS_LABEL: Record<string, string> = {
  AVAILABLE: "Livre",
  BOOKED: "Ocupado",
  BLOCKED: "Bloqueado",
  CANCELLED: "Cancelado",
  PAST: "Passado",
};
const KIND_LABEL: Record<string, string> = {
  CONSULTA: "Consulta",
  EXAME: "Exame",
  PROCEDIMENTO: "Procedimento",
  CIRURGIA: "Cirurgia",
  BLOQUEADO: "Bloqueado",
};
const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const MONTH_NAMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

const spDate = (d: string) => new Date(`${d}T00:00:00-03:00`);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const toKey = (d: Date) => {
  // Chave YYYY-MM-DD em America/Sao_Paulo (UTC-3 fixo).
  return new Date(d.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
};
const spWeekday = (key: string) => new Date(Date.parse(`${key}T12:00:00-03:00`) - 3 * 3_600_000).getUTCDay();

const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(iso));
const fmtTimeRange = (s: CalSlot) =>
  s.ends_at ? `${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)}` : fmtTime(s.starts_at);
const dayLabel = (key: string) =>
  new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(spDate(key));

function slotSituation(s: CalSlot): { label: string; badge: string; card: string } {
  if ((s.pending_requests ?? 0) > 0) return { label: "Pendente de confirmação", badge: "bg-amber-100 text-amber-800", card: "border-amber-300 bg-amber-50/70" };
  if (s.appointment?.status === "CONFIRMED") return { label: "Confirmado", badge: "bg-emerald-100 text-emerald-800", card: "border-emerald-300 bg-emerald-50/70" };
  if (s.appointment?.status === "CANCELLED") return { label: "Cancelado", badge: "bg-red-100 text-red-800", card: "border-red-300 bg-red-50/70" };
  if (s.appointment) return { label: s.appointment.status, badge: "bg-slate-200 text-slate-700", card: "border-slate-300 bg-slate-50" };
  if (s.status === "AVAILABLE") {
    return new Date(s.starts_at).getTime() < Date.now()
      ? { label: "Passado", badge: "bg-slate-100 text-slate-500", card: "border-slate-200 bg-slate-50/60" }
      : { label: "Livre", badge: "bg-emerald-50 text-emerald-700 border border-emerald-200", card: "border-emerald-200 bg-emerald-50/50" };
  }
  if (s.status === "CANCELLED") return { label: "Cancelado", badge: "bg-red-100 text-red-800", card: "border-red-300 bg-red-50/70" };
  if (s.status === "BLOCKED") return { label: SLOT_STATUS_LABEL[s.status] ?? s.status, badge: "bg-violet-100 text-violet-800", card: "border-violet-300 bg-violet-50/70" };
  return { label: SLOT_STATUS_LABEL[s.status] ?? s.status, badge: "bg-slate-100 text-slate-600", card: "border-slate-200 bg-card" };
}

function SlotCard({ slot, showProfessional, professionalNames }: { slot: CalSlot; showProfessional?: boolean; professionalNames: Map<string, string> }) {
  const sit = slotSituation(slot);
  const patient = slot.appointment?.patient?.full_name
    ?? slot.pending_request_details?.[0]?.patient_name
    ?? null;
  const kind = slot.effective_kind ? KIND_LABEL[slot.effective_kind] ?? slot.effective_kind : null;
  const service = slot.service ?? kind ?? null;
  return (
    <div className={`rounded-lg border border-l-4 px-2.5 py-2 text-xs space-y-1 ${sit.card}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold tabular-nums">{fmtTimeRange(slot)}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${sit.badge}`}>{sit.label}</span>
      </div>
      {patient ? (
        <p className="font-medium leading-tight truncate" title={patient}>{patient}</p>
      ) : service ? (
        <p className="text-muted-foreground leading-tight truncate" title={service}>{service}</p>
      ) : null}
      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="truncate">{service ?? kind ?? "—"}</span>
        {showProfessional && slot.professional_id && (
          <span className="truncate">{professionalNames.get(slot.professional_id) ?? "—"}</span>
        )}
      </div>
      {(slot.pending_requests ?? 0) > 1 && (
        <p className="text-[10px] text-amber-700">{slot.pending_requests} solicitações pendentes</p>
      )}
    </div>
  );
}

export function AgendaCalendar({ view, anchorDate, slots, monthDays, professionalNames, professionals, filters, onNavigate, onViewChange }: Props) {
  const [profFilter, setProfFilter] = useState("");
  // Filtros client-side — profissional é local do calendário; os demais
  // vêm dos filtros da tabela abaixo (mesma fonte de dados).
  const filtered = useMemo(() => slots.filter(s => {
    if (profFilter && s.professional_id !== profFilter) return false;
    if (filters.specialtyId && (s.effective_specialty_id ?? s.specialty_id) !== filters.specialtyId) return false;
    if (!filters.slotStatus && (s.status === "CANCELLED" || s.status === "PAST")) return false;
    if (filters.slotStatus && s.status !== filters.slotStatus) return false;
    if (filters.slotSource && s.source !== filters.slotSource) return false;
    return true;
  }), [slots, profFilter, filters]);

  const byDay = useMemo(() => {
    const m = new Map<string, CalSlot[]>();
    for (const s of filtered) {
      const k = toKey(new Date(s.starts_at));
      const arr = m.get(k) ?? [];
      arr.push(s);
      m.set(k, arr);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    return m;
  }, [filtered]);

  const monthMap = useMemo(() => new Map(monthDays.map(d => [d.date, d])), [monthDays]);

  // ---------- Navegação ----------
  const shift = (days: number) => onNavigate(toKey(addDays(spDate(anchorDate), days)));
  const weekStart = useMemo(() => {
    const off = (spWeekday(anchorDate) + 6) % 7;
    return toKey(addDays(spDate(anchorDate), -off));
  }, [anchorDate]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => toKey(addDays(spDate(weekStart), i))), [weekStart]);
  const monthGrid = useMemo(() => {
    const [y, m] = anchorDate.split("-").map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const lead = (first.getUTCDay() + 6) % 7; // segunda = 0
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells: Array<string | null> = [];
    for (let i = 0; i < lead; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push(`${anchorDate.slice(0, 7)}-${String(d).padStart(2, "0")}`);
    }
    return cells;
  }, [anchorDate]);

  const rangeLabel = view === "day"
    ? dayLabel(anchorDate)
    : view === "week"
      ? `${dayLabel(weekDays[0])} – ${dayLabel(weekDays[6])}`
      : `${MONTH_NAMES[Number(anchorDate.slice(5, 7)) - 1]} de ${anchorDate.slice(0, 4)}`;

  const navStep = view === "day" ? 1 : view === "week" ? 7 : 0;

  return (
    <section className="rounded-xl border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Calendário da agenda</h2>
          <p className="text-sm text-muted-foreground capitalize">{rangeLabel}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm max-w-48"
            value={profFilter}
            onChange={e => setProfFilter(e.target.value)}
            aria-label="Filtrar por profissional"
          >
            <option value="">Todos os profissionais</option>
            {professionals.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div className="flex rounded-lg border">
            {(["day", "week", "month"] as CalView[]).map(v => (
              <button
                key={v}
                type="button"
                onClick={() => onViewChange(v)}
                className={`px-3 py-1.5 text-sm ${view === v ? "bg-primary text-primary-foreground" : "hover:bg-muted"} ${v === "day" ? "rounded-l-lg" : v === "month" ? "rounded-r-lg" : ""}`}
              >
                {v === "day" ? "Dia" : v === "week" ? "Semana" : "Mês"}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigate(toKey(new Date()))}>Hoje</Button>
          <div className="flex">
            <Button variant="outline" size="sm" className="rounded-r-none" onClick={() => view === "month"
              ? (() => { const m = Number(anchorDate.slice(5, 7)); return onNavigate(m === 1 ? `${Number(anchorDate.slice(0, 4)) - 1}-12-01` : `${anchorDate.slice(0, 4)}-${String(m - 1).padStart(2, "0")}-01`); })()
              : shift(-navStep)} aria-label="Anterior">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button variant="outline" size="sm" className="rounded-l-none" onClick={() => view === "month"
              ? (() => { const m = Number(anchorDate.slice(5, 7)); return onNavigate(m === 12 ? `${Number(anchorDate.slice(0, 4)) + 1}-01-01` : `${anchorDate.slice(0, 4)}-${String(m + 1).padStart(2, "0")}-01`); })()
              : shift(navStep)} aria-label="Próximo">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {view === "day" && (
        <div className="overflow-x-auto">
          <div className="flex gap-3 min-w-max">
            {(() => {
              const groups = new Map<string, CalSlot[]>();
              for (const s of filtered.filter(x => toKey(new Date(x.starts_at)) === anchorDate)) {
                const key = s.professional_id ?? "";
                const arr = groups.get(key) ?? [];
                arr.push(s);
                groups.set(key, arr);
              }
              const ordered = [...groups.entries()].sort(([a], [b]) => {
                const na = a ? professionalNames.get(a) ?? a : "~~~";
                const nb = b ? professionalNames.get(b) ?? b : "~~~";
                return na.localeCompare(nb);
              });
              if (ordered.length === 0) {
                return <p className="text-sm text-muted-foreground py-6">Nenhum horário neste dia para os filtros atuais.</p>;
              }
              return ordered.map(([profId, list]) => (
                <div key={profId || "none"} className="w-56 shrink-0 space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground truncate">
                    {profId ? professionalNames.get(profId) ?? profId.slice(0, 8) : "Sem profissional"}
                  </p>
                  {list.map(s => <SlotCard key={s.id} slot={s} professionalNames={professionalNames} />)}
                </div>
              ));
            })()}
          </div>
        </div>
      )}

      {view === "week" && (
        <div className="overflow-x-auto">
          <div className="grid grid-cols-7 gap-3 min-w-[900px]">
            {weekDays.map(d => {
              const list = byDay.get(d) ?? [];
              const wd = spWeekday(d);
              return (
                <div key={d} className="space-y-2">
                  <p className={`text-xs font-semibold ${d === anchorDate ? "text-primary" : "text-muted-foreground"}`}>
                    {WEEKDAY_SHORT[wd]} · {d.slice(8, 10)}/{d.slice(5, 7)}
                  </p>
                  {list.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground/60 border border-dashed rounded-lg p-2">—</p>
                  ) : list.map(s => <SlotCard key={s.id} slot={s} showProfessional professionalNames={professionalNames} />)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {view === "month" && (
        <div>
          <div className="grid grid-cols-7 gap-px bg-border rounded-lg overflow-hidden border">
            {WEEKDAY_SHORT.map(w => (
              <div key={w} className="bg-muted/60 px-2 py-1.5 text-[11px] font-semibold text-muted-foreground text-center">{w}</div>
            ))}
            {monthGrid.map((d, i) => {
              if (!d) return <div key={`e${i}`} className="bg-card min-h-24" />;
              const info = monthMap.get(d);
              const isToday = d === toKey(new Date());
              const isAnchor = d === anchorDate;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => onNavigate(d)}
                  className={`bg-card min-h-24 p-1.5 text-left align-top hover:bg-muted/50 transition-colors ${isAnchor ? "ring-1 ring-primary" : ""}`}
                >
                  <span className={`text-xs font-medium ${isToday ? "text-primary" : "text-foreground"}`}>{Number(d.slice(8, 10))}</span>
                  {info && (
                    <div className="mt-1 space-y-0.5">
                      {info.confirmed.slice(0, 2).map((c, j) => (
                        <p key={j} className="text-[10px] leading-tight truncate rounded bg-emerald-50 text-emerald-800 px-1 py-0.5" title={c.label}>
                          {c.time} {c.label}
                        </p>
                      ))}
                      {info.confirmedMore > 0 && <p className="text-[10px] text-emerald-700">+{info.confirmedMore} confirmado(s)</p>}
                      {info.pending > 0 && <p className="text-[10px] text-amber-700">{info.pending} pendente(s)</p>}
                      {info.cancelled > 0 && <p className="text-[10px] text-red-700">{info.cancelled} cancelado(s)</p>}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground mt-2">Clique em um dia para abrir a visão diária.</p>
        </div>
      )}
    </section>
  );
}
