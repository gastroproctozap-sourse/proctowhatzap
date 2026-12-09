import { store, storeConfigured, clinicId, scope } from "../../src/lib/supabase/store";
import {
  classifySlot,
  clearSlotClassification,
  createCatalogItem,
  listClassificationHistory,
  listClassifications,
  listScheduleRules,
  materializeScheduleDay,
  upsertScheduleRule,
  deactivateScheduleRule,
  effectiveSlotKind,
  slotOffersKind,
} from "../../src/lib/clinic/slot-agenda";

// Teste de integração controlado — dados 100% sintéticos (prefixo ZZTESTE),
// removidos ao final. Nenhum paciente/horário real é tocado.

const ACTOR = "qa-synthetic";
const DATE = "2026-12-08"; // terça-feira → weekday 2
const results: string[] = [];
const ok = (name: string, cond: boolean, extra = "") => {
  results.push(`${cond ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) process.exitCode = 1;
};

async function del(table: string, filter: string) {
  await store(`${table}?${filter}`, { method: "DELETE" }).catch(() => {});
}

let profId = "", procId = "", ruleId = "", ruleNoDurId = "";
let slotIds: string[] = [];

async function main() {
  if (!storeConfigured()) { console.log("store not configured"); return; }
  const tag = `ZZTESTE${Date.now().toString(36).toUpperCase()}`;

  try {
    // 1) Catálogo sintético
    const prof = await createCatalogItem({ kind: "PROFESSIONAL", name: `${tag} Dr`, actorId: ACTOR });
    profId = prof.item.id;
    const proc = await createCatalogItem({ kind: "PROCEDURE", name: `${tag} Exame`, actorId: ACTOR });
    procId = proc.item.id;
    ok("catalog_professional_created", !!profId);
    ok("catalog_procedure_created", !!procId);

    // 2) Regra semanal sintética (janela 01:00-02:00, duração 30, intervalo 0)
    const rule = await upsertScheduleRule({
      professionalId: profId, weekday: 2, windowStart: "01:00", windowEnd: "02:00",
      classification: "CONSULTA", durationMinutes: 30, intervalMinutes: 0,
      note: "teste sintético", actorId: ACTOR,
    });
    ruleId = rule.id;
    ok("rule_created", !!ruleId && rule.duration_minutes === 30);

    // 3) Regra sem duração NÃO gera slots
    const ruleNoDur = await upsertScheduleRule({
      professionalId: profId, weekday: 2, windowStart: "03:00", windowEnd: "04:00",
      classification: "EXAME", procedureId: procId, durationMinutes: null,
      note: "sem duração", actorId: ACTOR,
    });
    ruleNoDurId = ruleNoDur.id;
    const mat1 = await materializeScheduleDay(DATE);
    ok("materialize_generates_only_with_duration", mat1.generated === 2, `generated=${mat1.generated} skippedNoDuration=${mat1.skippedNoDuration}`);
    ok("no_duration_rule_skipped", mat1.skippedNoDuration >= 1);

    // 4) Slots gerados + classificação automática CONSULTA
    const slots = await store<any[]>(
      `clinic_slots?${scope({ source: "eq.WA_AKG", source_slot_key: `like.WAAGK:${ruleId}:${DATE}:*`, select: "id,source,service,starts_at,status,professional_id" })}`,
      { method: "GET" },
    );
    slotIds = slots.map(s => s.id);
    ok("slots_generated_wa_akg", slotIds.length === 2, `n=${slotIds.length}`);
    const clsMap = await listClassifications(slotIds);
    ok("auto_classification_consulta", slotIds.every(id => clsMap.get(id)?.classification === "CONSULTA"));

    // 5) Reclassificação pontual → BLOQUEADO
    const s0 = slots[0];
    const rec = await classifySlot({ slotId: s0.id, classification: "BLOQUEADO", actorId: ACTOR, note: "teste bloqueio" });
    ok("reclassify_blocked", rec.classification.classification === "BLOQUEADO");
    const cls2 = await listClassifications([s0.id]);
    const eff = effectiveSlotKind(s0, cls2.get(s0.id) ?? null);
    ok("effective_kind_blocked", eff === "BLOQUEADO");
    ok("blocked_never_offered", !slotOffersKind(eff, "CONSULTA") && !slotOffersKind(eff, "EXAME"));

    // 6) Concorrência: PATCH com updated_at obsoleto → 0 linhas (guard)
    const stale = await store<any[]>(
      `clinic_slot_classifications?${scope({ slot_id: `eq.${s0.id}`, updated_at: `eq.2000-01-01T00:00:00Z`, select: "id" })}`,
      { method: "PATCH", body: JSON.stringify({ note: "stale" }) },
    );
    ok("concurrency_guard_empty_update", Array.isArray(stale) && stale.length === 0);

    // 7) Reclassificar para EXAME com procedimento + histórico
    const rec2 = await classifySlot({ slotId: s0.id, classification: "EXAME", procedureId: procId, actorId: ACTOR });
    ok("reclassify_exam_with_procedure", rec2.classification.procedure_id === procId);
    const hist = await listClassificationHistory(s0.id);
    ok("history_append_only", hist.length >= 2 && hist.every(h => ["SLOT_RECLASSIFIED", "SLOT_CLASSIFICATION_CLEARED"].includes(h.result)), `events=${hist.length}`);
    const payload = hist[0]?.payload as any;
    ok("audit_has_prev_new_actor", payload?.previousKind != null && payload?.newKind === "EXAME" && payload?.actorId === ACTOR);

    // 8) Restaurar padrão (clear)
    const cleared = await clearSlotClassification({ slotId: s0.id, actorId: ACTOR });
    ok("clear_classification", cleared.cleared === true);
    const cls3 = await listClassifications([s0.id]);
    ok("override_removed", !cls3.has(s0.id));
    const effAfter = effectiveSlotKind(s0, cls3.get(s0.id) ?? null);
    ok("derived_kind_after_clear", effAfter === "CONSULTA", `kind=${effAfter}`);

    // 9) Regras listadas
    const rules = await listScheduleRules({});
    ok("rules_listed", rules.some(r => r.id === ruleId));

    // 10) Validações negativas
    let threw = false;
    try { await upsertScheduleRule({ professionalId: profId, weekday: 9, windowStart: "01:00", windowEnd: "02:00", classification: "CONSULTA", actorId: ACTOR }); } catch { threw = true; }
    ok("invalid_weekday_rejected", threw);
    threw = false;
    try { await upsertScheduleRule({ professionalId: profId, weekday: 2, windowStart: "05:00", windowEnd: "04:00", classification: "CONSULTA", actorId: ACTOR }); } catch { threw = true; }
    ok("inverted_window_rejected", threw);
    threw = false;
    try { await classifySlot({ slotId: "00000000-0000-0000-0000-000000000000", classification: "CONSULTA", actorId: ACTOR }); } catch (e: any) { threw = e?.status === 404 || /não encontrado/i.test(e?.message ?? ""); }
    ok("unknown_slot_404", threw);

    // 11) Desativar regra
    await deactivateScheduleRule(ruleNoDurId);
    const rulesAfter = await listScheduleRules({ activeOnly: true });
    ok("rule_deactivated", !rulesAfter.some(r => r.id === ruleNoDurId));
  } finally {
    // Cleanup total dos dados sintéticos.
    for (const id of slotIds) {
      await del("clinic_slot_classifications", `slot_id=eq.${id}`);
    }
    if (ruleId) await del("clinic_slots", `source_slot_key=like.WAAGK:${ruleId}:*`);
    for (const rid of [ruleId, ruleNoDurId]) {
      if (rid) await del("clinic_schedule_rules", `id=eq.${rid}`);
    }
    if (profId) await del("clinic_catalog_items", `id=eq.${profId}`);
    if (procId) await del("clinic_catalog_items", `id=eq.${procId}`);
    console.log("CLEANUP_DONE");
  }

  console.log(results.join("\n"));
  const fails = results.filter(r => r.startsWith("FAIL")).length;
  console.log(`TOTAL ${results.length} PASS ${results.length - fails} FAIL ${fails}`);
}

main().catch(e => { console.error(e); process.exit(1); });
