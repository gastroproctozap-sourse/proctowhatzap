import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const C = process.env.CLINIC_TENANT_ID!;

async function get(p: string) {
  const r = await fetch(`${BASE}/rest/v1/${p}`, { headers: H });
  return r.json();
}

async function main() {
  const profs = await get(`clinic_catalog_items?clinic_id=eq.${C}&kind=eq.PROFESSIONAL&active=eq.true&select=id,name,source,source_id&order=name&limit=100`);
  console.log(`PROFISSIONAIS ativos: ${profs.length}`);
  for (const p of profs) console.log(`  ${p.source ?? "?"} | ${p.source_id ?? "-"} | ${p.name}`);

  // Regras ativas por profissional não-XCLINIC
  const rules = await get(`clinic_schedule_rules?clinic_id=eq.${C}&active=eq.true&select=id,professional_id,note&limit=100`);
  const profIds = [...new Set(rules.map((r: any) => r.professional_id))];
  const ruleProfs = profIds.length ? await get(`clinic_catalog_items?id=in.(${profIds.join(",")})&select=id,name,source`) : [];
  const byId = new Map(ruleProfs.map((p: any) => [p.id, p]));
  console.log(`\nREGRAS ativas por profissional:`);
  const count = new Map<string, number>();
  for (const r of rules) count.set(r.professional_id, (count.get(r.professional_id) ?? 0) + 1);
  for (const [pid, n] of count) {
    const p = byId.get(pid) as any;
    console.log(`  ${p?.name ?? pid} [${p?.source ?? "?"}] → ${n} regras`);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
