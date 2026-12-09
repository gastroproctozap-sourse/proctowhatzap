import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope } = await import("../../src/lib/supabase/store.ts");

// slot da solicitação
const slots = await store<any[]>(`clinic_slots?${scope({ id: "eq.103ddb85-64f0-4ac1-83ae-104062c78762", select: "id,professional_id,specialty_id,service,starts_at,status,source" })}`).catch(e => { console.log("slot err", String(e).slice(0, 200)); return []; });
console.log("=== slot ===", JSON.stringify(slots));

// profissional do slot
const pid = (slots as any[])[0]?.professional_id;
if (pid) {
  const profs = await store<any[]>(`clinic_catalog_items?${scope({ id: `eq.${pid}`, select: "id,name,source,active,attributes" })}`).catch(() => []);
  console.log("=== professional ===", JSON.stringify(profs)?.slice(0, 600));
}
// especialidade
const sid = (slots as any[])[0]?.specialty_id;
if (sid) {
  const specs = await store<any[]>(`clinic_catalog_items?${scope({ id: `eq.${sid}`, select: "id,name,source,active" })}`).catch(() => []);
  console.log("=== specialty ===", JSON.stringify(specs)?.slice(0, 400));
}

// catálogo de profissionais DEMO / Acácio / Proctologista
const demos = await store<any[]>(`clinic_catalog_items?${scope({
  type: "eq.PROFESSIONAL",
  select: "id,name,source,active,attributes",
  or: "(name.ilike.*DEMO*,name.ilike.*Acácio*,name.ilike.*Acacio*,name.ilike.*Proctologista*)",
  limit: "30",
})}`).catch(e => { console.log("cat err", String(e).slice(0, 200)); return []; });
console.log("\n=== professionals DEMO/Acácio/Proctologista ===");
for (const p of demos as any[]) console.log(p.id, "|", p.name, "|", p.source, "| active:", p.active, "|", JSON.stringify(p.attributes)?.slice(0, 120));
