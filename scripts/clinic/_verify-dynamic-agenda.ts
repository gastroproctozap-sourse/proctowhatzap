import { store, storeConfigured, clinicId, scope } from "../../src/lib/supabase/store";

// Verificação READ-ONLY pós-migração: tabelas, colunas, RLS, grants.

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SECRET = process.env.SUPABASE_SECRET_KEY!;
const ANON = process.env.SUPABASE_PUBLISHABLE_KEY!;

async function rest(path: string, key: string) {
  const res = await fetch(new URL(`/rest/v1/${path}`, SUPABASE_URL), {
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  });
  return { status: res.status, body: await res.text() };
}

async function main() {
  if (!storeConfigured()) { console.log("store not configured"); return; }

  // 1) OpenAPI: definições das novas tabelas
  const spec = await rest("", SECRET);
  const defs = (JSON.parse(spec.body)?.definitions ?? {}) as Record<string, { properties?: Record<string, { type?: string; format?: string; description?: string }> }>;
  for (const t of ["clinic_slot_classifications", "clinic_schedule_rules"]) {
    const def = defs[t];
    if (!def) { console.log("MISSING_TABLE_DEF", t); continue; }
    console.log("TABLE", t, "cols:", Object.keys(def.properties ?? {}).join(","));
  }

  // 2) Leitura com service key (deve funcionar, 0 linhas)
  for (const t of ["clinic_slot_classifications", "clinic_schedule_rules"]) {
    const r = await rest(`${t}?select=*&limit=1`, SECRET);
    console.log("SVC_READ", t, r.status, r.body.slice(0, 120));
  }

  // 3) Teste negativo: anon/publishable key NÃO pode ler (RLS+revoke)
  for (const t of ["clinic_slot_classifications", "clinic_schedule_rules"]) {
    const r = await rest(`${t}?select=*&limit=1`, ANON);
    console.log("ANON_READ", t, r.status, r.body.slice(0, 160));
  }

  // 4) Escrita com service key em registro sintético mínimo? NÃO — sem
  //    dados reais e sem lixo: apenas valida permissões via OPTIONS/HEAD.
  //    Em vez disso, valida RPC de auditoria existente (já usada antes).
  const hist = await store<any[]>(
    `clinic_attendance_results?${scope({ select: "id,result,created_at", limit: "1" })}`,
    { method: "GET" },
  ).catch(e => ({ err: String(e) }));
  console.log("AUDIT_TABLE_READ", Array.isArray(hist) ? `ok (${hist.length})` : JSON.stringify(hist));

  // 5) Colunas críticas conferidas contra o código
  const cls = defs["clinic_slot_classifications"]?.properties ?? {};
  const rule = defs["clinic_schedule_rules"]?.properties ?? {};
  const needCls = ["id", "clinic_id", "slot_id", "classification", "procedure_id", "note", "updated_by", "created_at", "updated_at"];
  const needRule = ["id", "clinic_id", "professional_id", "weekday", "window_start", "window_end", "classification", "procedure_id", "duration_minutes", "interval_minutes", "active", "note", "created_by", "created_at", "updated_at"];
  console.log("CLS_COLS_OK", needCls.every(c => c in cls), needCls.filter(c => !(c in cls)));
  console.log("RULE_COLS_OK", needRule.every(c => c in rule), needRule.filter(c => !(c in rule)));
}
main().catch(e => { console.error(e); process.exit(1); });
