import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ruleCandidateMinutes,
  ruleMatchesSlot,
  ruleStartSlotIdsForDay,
  createUnifiedSlotContext,
  effectiveKindForSlot,
  slotsNeededForDuration,
  validateConsecutiveSpan,
  type ScheduleRule,
  type SpanSlot,
} from "../../src/lib/clinic/slot-agenda";

// ---------- Agenda unificada: precedência e duração ----------
// Motor puro — sem Supabase. Cobre: regra padrão, override pontual,
// restauração (sem override → regra), slot sem regra, multi-slot 60min,
// intervalo indisponível e bloqueio pontual.

const PROF = "uuid-med-real";

function rule(partial: Partial<ScheduleRule>): ScheduleRule {
  return {
    id: "rule-1",
    clinic_id: "c1",
    professional_id: PROF,
    weekday: 3, // quarta
    window_start: "08:00:00",
    window_end: "12:00:00",
    classification: "CONSULTA",
    procedure_id: null,
    duration_minutes: 30,
    interval_minutes: 0,
    active: true,
    valid_from: null,
    valid_to: null,
    note: null,
    created_by: null,
    created_at: "",
    updated_at: "",
    ...partial,
  };
}

// Slot XCLINIC real: quarta-feira 2026-12-02, 08:00 -03:00 = 11:00Z
const SLOT_0800: SpanSlot & { source: string; service: string | null } = {
  id: "slot-0800",
  starts_at: "2026-12-02T11:00:00.000Z",
  ends_at: "2026-12-02T11:30:00.000Z",
  status: "AVAILABLE",
  professional_id: PROF,
  source: "XCLINIC",
  service: null,
};
const SLOT_0830 = { ...SLOT_0800, id: "slot-0830", starts_at: "2026-12-02T11:30:00.000Z", ends_at: "2026-12-02T12:00:00.000Z" };
const SLOT_0900 = { ...SLOT_0800, id: "slot-0900", starts_at: "2026-12-02T12:00:00.000Z", ends_at: "2026-12-02T12:30:00.000Z" };

test("ruleCandidateMinutes: grade do materializador (início + duração + intervalo)", () => {
  // 30min duração, 30min intervalo → passos de 60min: 08:00, 09:00, 10:00, 11:00 (11:00+30<=12:00)
  assert.deepEqual(ruleCandidateMinutes(rule({ duration_minutes: 30, interval_minutes: 30 })), [480, 540, 600, 660]);
  // duração 60, intervalo 0, janela 08:00–10:00 → 08:00, 09:00
  assert.deepEqual(ruleCandidateMinutes(rule({ window_end: "10:00:00", duration_minutes: 60, interval_minutes: 0 })), [480, 540]);
  // sem duração → sem candidatos
  assert.deepEqual(ruleCandidateMinutes(rule({ duration_minutes: null })), []);
});

test("ruleMatchesSlot: profissional, dia, janela, validade e fonte XCLINIC", () => {
  const r = rule({});
  assert.equal(ruleMatchesSlot(r, SLOT_0800), true);
  // slot de outro profissional não casa
  assert.equal(ruleMatchesSlot(r, { ...SLOT_0800, professional_id: "outro" }), false);
  // fonte WA_AKG nunca casa (slots reais apenas)
  assert.equal(ruleMatchesSlot(r, { ...SLOT_0800, source: "WA_AKG" }), false);
  // fora da janela: 13:00 local está fora de 08:00–12:00
  assert.equal(ruleMatchesSlot(r, { ...SLOT_0800, starts_at: "2026-12-02T16:00:00.000Z" }), false);
  // validade: regra só vale até 2026-12-01 → quarta 02/12 fora
  assert.equal(ruleMatchesSlot(rule({ valid_to: "2026-12-01" }), SLOT_0800), false);
  assert.equal(ruleMatchesSlot(rule({ valid_from: "2026-12-02", valid_to: "2026-12-31" }), SLOT_0800), true);
  // regra inativa não casa
  assert.equal(ruleMatchesSlot(rule({ active: false }), SLOT_0800), false);
});

test("effectiveKindForSlot: precedência override > regra > nenhum", () => {
  const rules = [rule({})];
  // sem override → regra define CONSULTA
  const viaRule = effectiveKindForSlot(SLOT_0800, null, rules);
  assert.equal(viaRule.kind, "CONSULTA");
  assert.equal(viaRule.source, "rule");
  // override pontual EXAME prevalece sobre a regra CONSULTA
  const viaOverride = effectiveKindForSlot(SLOT_0800, { classification: "EXAME", procedure_id: "proc-1", duration_minutes: 60 }, rules);
  assert.equal(viaOverride.kind, "EXAME");
  assert.equal(viaOverride.source, "override");
  assert.equal(viaOverride.durationMinutes, 60);
  // override BLOQUEADO vence tudo
  assert.equal(effectiveKindForSlot(SLOT_0800, { classification: "BLOQUEADO", procedure_id: null, duration_minutes: null }, rules).kind, "BLOQUEADO");
  // slot real sem regra → sem classe (nunca ofertável)
  const noRule = effectiveKindForSlot({ ...SLOT_0800, starts_at: "2026-12-02T16:30:00.000Z" }, null, rules);
  assert.equal(noRule.kind, null);
  assert.equal(noRule.source, "none");
});

test("slotsNeededForDuration: 30→1 slot, 60→2, 45→2", () => {
  assert.equal(slotsNeededForDuration(null), 1);
  assert.equal(slotsNeededForDuration(30), 1);
  assert.equal(slotsNeededForDuration(60), 2);
  assert.equal(slotsNeededForDuration(45), 2);
  assert.equal(slotsNeededForDuration(90), 3);
});

function kindOfFactory(rules: ScheduleRule[], overrides: Record<string, { classification: "CONSULTA" | "EXAME" | "PROCEDIMENTO" | "CIRURGIA" | "BLOQUEADO"; procedure_id: string | null; duration_minutes: number | null } | null>) {
  return (s: SpanSlot) =>
    effectiveKindForSlot(
      { source: "XCLINIC", service: null, professional_id: s.professional_id, starts_at: s.starts_at },
      overrides[s.id] ?? null,
      rules,
    );
}

test("validateConsecutiveSpan: 60min exige 2 slots contíguos mesma classe", () => {
  const rules = [rule({})]; // CONSULTA 08:00–12:00 cobre 08:00 e 08:30
  const day = [SLOT_0800, SLOT_0830, SLOT_0900];
  const kindOf = kindOfFactory(rules, {});
  // 60min a partir das 08:00 cobre 08:00+08:30
  assert.deepEqual(validateConsecutiveSpan(SLOT_0800, 2, day, kindOf, new Set()), ["slot-0800", "slot-0830"]);
  // 60min a partir das 08:30 cobre 08:30+09:00
  assert.deepEqual(validateConsecutiveSpan(SLOT_0830, 2, day, kindOf, new Set()), ["slot-0830", "slot-0900"]);
  // último slot do dia não tem sucessor → inválido
  const last = { ...SLOT_0900, id: "slot-1130", starts_at: "2026-12-02T14:30:00.000Z", ends_at: "2026-12-02T15:00:00.000Z" };
  const rulesWide = [rule({ window_end: "15:00:00" })];
  assert.equal(validateConsecutiveSpan(last, 2, [last], kindOfFactory(rulesWide, {}), new Set()), null);
});

test("validateConsecutiveSpan: override BLOQUEADO no vizinho invalida o span", () => {
  const rules = [rule({})];
  const day = [SLOT_0800, SLOT_0830, SLOT_0900];
  // 08:30 bloqueado pontualmente → atendimento 60min das 08:00 falha
  const kindOf = kindOfFactory(rules, { "slot-0830": { classification: "BLOQUEADO", procedure_id: null, duration_minutes: null } });
  assert.equal(validateConsecutiveSpan(SLOT_0800, 2, day, kindOf, new Set()), null);
  // mas 30min das 08:00 continua válida
  assert.deepEqual(validateConsecutiveSpan(SLOT_0800, 1, day, kindOf, new Set(["slot-0830"])), ["slot-0800"]);
});

test("validateConsecutiveSpan: classes diferentes não se fundem", () => {
  const rules = [rule({})];
  // 08:30 com override EXAME → span CONSULTA de 60min quebra na fronteira
  const kindOf = kindOfFactory(rules, { "slot-0830": { classification: "EXAME", procedure_id: "proc-x", duration_minutes: null } });
  assert.equal(validateConsecutiveSpan(SLOT_0800, 2, [SLOT_0800, SLOT_0830, SLOT_0900], kindOf, new Set()), null);
});

test("validateConsecutiveSpan: slot ocupado/busy nunca é coberto", () => {
  const rules = [rule({})];
  const day = [SLOT_0800, SLOT_0830];
  const kindOf = kindOfFactory(rules, {});
  // 08:30 já tem solicitação pendente → span inválido
  assert.equal(validateConsecutiveSpan(SLOT_0800, 2, day, kindOf, new Set(["slot-0830"])), null);
  // início já ocupado → inválido
  assert.equal(validateConsecutiveSpan(SLOT_0800, 1, day, kindOf, new Set(["slot-0800"])), null);
});

// ---------- Resolvedor grade-snapped (interval_minutes) ----------
// Grade real XCLINIC: slots de 30min. O próximo início elegível é o
// primeiro slot real >= início anterior + duration + interval.

// Gera a grade do dia: 08:00–11:30 a cada 30min (quarta 2026-12-02).
function gridDay(profId = PROF, fromMin = 480, toMin = 690): SpanSlot[] {
  const out: SpanSlot[] = [];
  for (let m = fromMin; m <= toMin; m += 30) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    const end = m + 30;
    out.push({
      id: "s-" + profId.slice(0, 4) + "-" + m,
      starts_at: "2026-12-02T" + hh + ":" + mm + ":00-03:00",
      ends_at: "2026-12-02T" + String(Math.floor(end / 60)).padStart(2, "0") + ":" + String(end % 60).padStart(2, "0") + ":00-03:00",
      status: "AVAILABLE",
      professional_id: profId,
      source: "XCLINIC",
      service: null,
    });
  }
  return out;
}
const times = (ids: Set<string>, day: SpanSlot[]) =>
  [...ids].map(id => day.find(s => s.id === id)!.starts_at.slice(11, 16)).sort();

test("greedy int=0 dur=30: todos os slots da grade na janela", () => {
  const day = gridDay();
  const ids = ruleStartSlotIdsForDay(rule({ window_start: "08:00:00", window_end: "12:00:00", duration_minutes: 30, interval_minutes: 0 }), day);
  // 08:00…11:30 = 8 slots
  assert.equal(ids.size, 8);
});

test("greedy int=10 dur=30: 08:00 → próximo início 09:00 (grade real)", () => {
  const day = gridDay();
  const ids = ruleStartSlotIdsForDay(rule({ window_start: "08:00:00", window_end: "12:00:00", duration_minutes: 30, interval_minutes: 10 }), day);
  // step=40 → teóricos 08:00,08:40,09:20,10:00,10:40,11:20 → grade: 08:00,09:00,10:00,11:00
  assert.deepEqual(times(ids, day), ["08:00", "09:00", "10:00", "11:00"]);
});

test("greedy int=30 dur=30: início a cada hora", () => {
  const day = gridDay();
  const ids = ruleStartSlotIdsForDay(rule({ window_start: "08:00:00", window_end: "12:00:00", duration_minutes: 30, interval_minutes: 30 }), day);
  assert.deepEqual(times(ids, day), ["08:00", "09:00", "10:00", "11:00"]);
});

test("greedy dur=60 int=0: início a cada hora (consome 2 slots no span)", () => {
  const day = gridDay();
  const ids = ruleStartSlotIdsForDay(rule({ window_start: "08:00:00", window_end: "12:00:00", duration_minutes: 60, interval_minutes: 0 }), day);
  // cursor = start+60 → 08:00, 09:00, 10:00, 11:00 (11:00+60<=12:00)
  assert.deepEqual(times(ids, day), ["08:00", "09:00", "10:00", "11:00"]);
});

test("greedy dur=60 int=30: cursor = início+90 → 08:00, 09:30, 11:00", () => {
  const day = gridDay();
  const ids = ruleStartSlotIdsForDay(rule({ window_start: "08:00:00", window_end: "12:00:00", duration_minutes: 60, interval_minutes: 30 }), day);
  // após 08:00 (termina 09:00) + 30min intervalo → próximo início ≥09:30;
  // após 09:30 (termina 10:30) → ≥11:00; após 11:00 (termina 12:00) → nenhum
  assert.deepEqual(times(ids, day), ["08:00", "09:30", "11:00"]);
});

test("greedy: médico sem slots no dia → conjunto vazio", () => {
  const ids = ruleStartSlotIdsForDay(rule({}), []);
  assert.equal(ids.size, 0);
});

test("greedy: regra inativa ou sem duração → vazio", () => {
  const day = gridDay();
  assert.equal(ruleStartSlotIdsForDay(rule({ active: false }), day).size, 0);
  assert.equal(ruleStartSlotIdsForDay(rule({ duration_minutes: null }), day).size, 0);
});

test("greedy: slots de outro profissional/dia não entram", () => {
  const day = [...gridDay(), ...gridDay("outro-prof")];
  const ids = ruleStartSlotIdsForDay(rule({}), day);
  // só os 8 do PROF
  assert.equal(ids.size, 8);
});

test("contexto unificado: precedência override > regra; restauração volta à regra", () => {
  const day = gridDay();
  const ctx = createUnifiedSlotContext([rule({})], day);
  const s8 = day[0];
  // sem override → regra CONSULTA
  assert.equal(ctx.kindFor(s8, null).kind, "CONSULTA");
  assert.equal(ctx.kindFor(s8, null).source, "rule");
  // override EXAME → prevalece
  const ov = ctx.kindFor(s8, { classification: "EXAME", procedure_id: "p1", duration_minutes: null });
  assert.equal(ov.kind, "EXAME");
  assert.equal(ov.source, "override");
  // "restaurar" = override null de novo → CONSULTA (regra intacta)
  assert.equal(ctx.kindFor(s8, null).kind, "CONSULTA");
});

test("contexto unificado: regras sobrepostas — menor window_start vence", () => {
  const day = gridDay();
  const r1 = rule({ id: "r-manha", window_start: "08:00:00", window_end: "10:00:00", classification: "CONSULTA" });
  const r2 = rule({ id: "r-tarde", window_start: "09:00:00", window_end: "12:00:00", classification: "EXAME", procedure_id: "proc-x" });
  const ctx = createUnifiedSlotContext([r2, r1], day);
  // 09:30 está nas duas janelas → vence r-manha (08:00 < 09:00)
  const s95 = day.find(s => s.starts_at.includes("09:30"))!;
  const info = ctx.kindFor(s95, null);
  assert.equal(info.ruleId, "r-manha");
  assert.equal(info.kind, "CONSULTA");
  // 10:30 só casa r-tarde → EXAME
  const s105 = day.find(s => s.starts_at.includes("10:30"))!;
  assert.equal(ctx.kindFor(s105, null).kind, "EXAME");
});

test("contexto unificado: override BLOQUEADO invalida span de 60min", () => {
  const day = gridDay();
  const ctx = createUnifiedSlotContext([rule({ duration_minutes: 60, interval_minutes: 0 })], day);
  const kindOf = (s: SpanSlot) => ctx.kindFor(s, s.id === "s-uuid-510" ? { classification: "BLOQUEADO", procedure_id: null, duration_minutes: null } : null);
  // span 08:00+08:30 (s-uuid-480,s-uuid-510): 08:30 bloqueado → inválido
  assert.equal(validateConsecutiveSpan(day[0], 2, day, kindOf, new Set()), null);
  // span 09:00+09:30 válido
  assert.deepEqual(validateConsecutiveSpan(day[2], 2, day, kindOf, new Set()), ["s-uuid-540", "s-uuid-570"]);
});
