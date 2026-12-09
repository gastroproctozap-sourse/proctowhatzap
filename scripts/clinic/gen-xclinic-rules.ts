import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

// Gera clinic_schedule_rules a partir da grade REAL de slots XCLINIC:
// para cada (profissional, dia-da-semana) com slots futuros, uma regra
// CONSULTA cobrindo a janela observada, com duration = MDC dos
// intervalos da grade e interval_minutes = 0 — cada horário do XClinic
// vira um início ofertável, fiel ao que o médico configurou na origem.
// Regras auto-geradas levam note "XClinic:auto" — edição posterior na
// tela "Programação semanal" é preservada (o script não sobrescreve
// regras manuais; na re-execução ele reconcilia apenas as auto).
// Uso: node --env-file=.env --import tsx scripts/clinic/gen-xclinic-rules.ts [--dry-run]

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const CLINIC = process.env.CLINIC_TENANT_ID!;
const H = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  "Content-Type": "application/json",
  Prefer: "return=representation",
};
const DRY = process.argv.includes("--dry-run");
const AUTO_NOTE = "XClinic:auto";

type SlotRow = { id: string; professional_id: string | null; starts_at: string; status: string };
type RuleRow = { id: string; professional_id: string; weekday: number; window_start: string; window_end: string; classification: string; duration_minutes: number | null; interval_minutes: number | null; active: boolean };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init?.headers ?? {}) } });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

function gcd(a: number, b: number): number {
  while (b) { const t = b; b = a % b; a = t; }
  return a;
}

// Hora local da clínica (UTC-3 fixo) → { weekday JS 0=dom..6=sáb, minutes }.
function localParts(iso: string) {
  const d = new Date(Date.parse(iso) - 3 * 3600_000);
  return { weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
const mm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;

async function main() {
  // Slots XCLINIC futuros não cancelados, com profissional.
  const slots: SlotRow[] = [];
  for (let off = 0; off < 20000; off += 1000) {
    const page = await api<SlotRow[]>(
      `clinic_slots?clinic_id=eq.${CLINIC}&source=eq.XCLINIC&status=neq.CANCELLED&professional_id=not.is.null&starts_at=gte.${new Date().toISOString()}&select=id,professional_id,starts_at,status&order=starts_at.asc&limit=1000&offset=${off}`,
    );
    slots.push(...page);
    if (page.length < 1000) break;
  }
  console.log(`slots futuros com profissional: ${slots.length}`);

  // Agrupa por (profissional, weekday) → minutos de início ordenados.
  const groups = new Map<string, { prof: string; weekday: number; mins: Set<number> }>();
  for (const s of slots) {
    const { weekday, minutes } = localParts(s.starts_at);
    const key = `${s.professional_id}|${weekday}`;
    const g = groups.get(key) ?? { prof: s.professional_id as string, weekday, mins: new Set<number>() };
    g.mins.add(minutes);
    groups.set(key, g);
  }

  // Regras auto existentes (para reconciliação idempotente).
  const existing = await api<RuleRow[]>(
    `clinic_schedule_rules?clinic_id=eq.${CLINIC}&note=like.XClinic:auto*&select=id,professional_id,weekday,window_start,window_end,classification,duration_minutes,interval_minutes,active`,
  );
  const autoKey = (r: { professional_id: string; weekday: number; window_start: string; window_end: string }) =>
    `${r.professional_id}|${r.weekday}|${String(r.window_start).slice(0, 5)}|${String(r.window_end).slice(0, 5)}`;
  const existingAuto = new Map(existing.map(r => [autoKey(r), r]));

  const desired: Array<{ professional_id: string; weekday: number; window_start: string; window_end: string; duration_minutes: number }> = [];
  for (const g of groups.values()) {
    const sorted = [...g.mins].sort((a, b) => a - b);
    let step = 0;
    for (let i = 1; i < sorted.length; i++) step = step ? gcd(step, sorted[i] - sorted[i - 1]) : sorted[i] - sorted[i - 1];
    if (!step || step <= 0) continue; // grade irregular sem MDC — não inventa
    desired.push({
      professional_id: g.prof,
      weekday: g.weekday,
      window_start: mm(sorted[0]),
      // window_end = último início + um passo (cobre o último slot).
      window_end: mm(sorted[sorted.length - 1] + step),
      duration_minutes: step,
    });
  }
  console.log(`regras desejadas: ${desired.length} | auto existentes: ${existing.length}`);

  const desiredKeys = new Set(desired.map(d => autoKey(d)));
  // Desativa auto-regras que não correspondem mais à grade atual.
  const stale = existing.filter(r => !desiredKeys.has(autoKey(r)) && r.active);
  if (stale.length && !DRY) {
    await api(`clinic_schedule_rules?id=in.(${stale.map(r => r.id).join(",")})`, {
      method: "PATCH",
      body: JSON.stringify({ active: false }),
    });
  }
  console.log(`auto-regras a desativar: ${stale.length}`);

  let created = 0, kept = 0;
  for (const d of desired) {
    const key = autoKey(d);
    const prev = existingAuto.get(key);
    if (prev) {
      // Reativa se estava inativa e garante duration/janela corretos.
      if (!prev.active || prev.duration_minutes !== d.duration_minutes) {
        if (!DRY) {
          await api(`clinic_schedule_rules?id=eq.${prev.id}`, {
            method: "PATCH",
            body: JSON.stringify({ active: true, duration_minutes: d.duration_minutes, interval_minutes: 0, window_start: d.window_start, window_end: d.window_end }),
          });
        }
      } else kept++;
      continue;
    }
    if (!DRY) {
      await api("clinic_schedule_rules", {
        method: "POST",
        body: JSON.stringify({
          clinic_id: CLINIC,
          professional_id: d.professional_id,
          weekday: d.weekday,
          window_start: d.window_start,
          window_end: d.window_end,
          classification: "CONSULTA",
          procedure_id: null,
          duration_minutes: d.duration_minutes,
          interval_minutes: 0,
          active: true,
          note: AUTO_NOTE,
          created_by: "xclinic-sync",
        }),
      });
    }
    created++;
  }
  console.log(`${DRY ? "[dry-run] " : ""}criadas=${created} mantidas=${kept} desativadas=${stale.length}`);
  for (const d of desired.slice(0, 20)) {
    console.log(`  wd=${d.weekday} ${d.window_start.slice(0, 5)}-${d.window_end.slice(0, 5)} dur=${d.duration_minutes}min prof=${d.professional_id.slice(0, 8)}`);
  }
}
main().catch(e => { console.error("FALHOU:", e); process.exit(1); });
