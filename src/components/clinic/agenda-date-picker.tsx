"use client";

import { useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

// ============================================================
// agenda-date-picker.tsx — seletor de data moderno (popover com
// mini-calendário mensal) para filtrar a agenda. Trabalha com
// chaves YYYY-MM-DD em America/Sao_Paulo, mesmo contrato do
// restante do módulo de agenda.
// ============================================================

const WEEKDAY_SHORT = ["D", "S", "T", "Q", "Q", "S", "S"];
const MONTH_NAMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

const todayKey = () => {
  const now = new Date();
  return new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
};
const monthKeyOf = (dateKey: string) => dateKey.slice(0, 7);
const shiftMonth = (monthKey: string, delta: number) => {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthLabel = (monthKey: string) => {
  const [y, m] = monthKey.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]} de ${y}`;
};
const dayLabel = (key: string) =>
  new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(new Date(`${key}T12:00:00-03:00`));

function monthGrid(monthKey: string): Array<string | null> {
  const [y, m] = monthKey.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7; // segunda = 0
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: Array<string | null> = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${monthKey}-${String(d).padStart(2, "0")}`);
  }
  return cells;
}

type Props = {
  value: string; // YYYY-MM-DD
  onChange: (dateKey: string) => void;
};

export function AgendaDatePicker({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => monthKeyOf(value));
  const cells = useMemo(() => monthGrid(viewMonth), [viewMonth]);
  const today = todayKey();

  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (o) setViewMonth(monthKeyOf(value)); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="mt-1 flex h-9 w-full items-center gap-2 rounded-md border bg-background px-3 text-sm font-medium hover:bg-muted/50 transition-colors"
        >
          <CalendarDays className="h-4 w-4 text-muted-foreground shrink-0" />
          <span className="capitalize truncate">{dayLabel(value)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <div className="flex items-center justify-between mb-2">
          <p className="text-sm font-semibold capitalize">{monthLabel(viewMonth)}</p>
          <div className="flex">
            <button type="button" onClick={() => setViewMonth(m => shiftMonth(m, -1))} className="rounded p-1 hover:bg-muted" aria-label="Mês anterior">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setViewMonth(m => shiftMonth(m, 1))} className="rounded p-1 hover:bg-muted" aria-label="Próximo mês">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-7 gap-0.5 text-center">
          {WEEKDAY_SHORT.map((w, i) => (
            <span key={i} className="text-[10px] font-semibold text-muted-foreground py-1">{w}</span>
          ))}
          {cells.map((d, i) => {
            if (!d) return <span key={`e${i}`} />;
            const isSel = d === value;
            const isToday = d === today;
            return (
              <button
                key={d}
                type="button"
                onClick={() => { onChange(d); setOpen(false); }}
                className={`h-8 rounded-md text-xs transition-colors ${
                  isSel
                    ? "bg-primary text-primary-foreground font-semibold"
                    : isToday
                      ? "bg-primary/10 text-primary font-semibold hover:bg-primary/20"
                      : "hover:bg-muted"
                }`}
              >
                {Number(d.slice(8, 10))}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => { onChange(today); setOpen(false); }}
          className="mt-2 w-full rounded-md border py-1.5 text-xs font-medium hover:bg-muted transition-colors"
        >
          Hoje
        </button>
      </PopoverContent>
    </Popover>
  );
}
