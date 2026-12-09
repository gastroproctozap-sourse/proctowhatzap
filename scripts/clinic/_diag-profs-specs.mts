import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store, scope } = await import("../../src/lib/supabase/store.ts");

const q = (t: string, s: string) => store<any[]>(`${t}?${scope({ select: s, limit: "100" })}`).catch(e => { console.log(t, "err", String(e).slice(0, 120)); return []; });

const profs = await q("clinic_catalog_items", "id,name,kind,source,source_id,active,attributes");
console.log("=== catalog (kind/name/source/source_id/modalidade) ===");
for (const p of profs as any[]) {
  if (p.kind !== "PROFESSIONAL" && p.kind !== "SPECIALTY") continue;
  const mod = p.attributes?.modalidade ?? p.attributes?.modalidade_medico ?? "-";
  console.log(p.kind, "|", p.name, "|", p.source, "|", p.source_id, "| mod:", mod, "| active:", p.active);
}

const specs = await q("clinic_specialties", "id,name,source,active");
console.log("\n=== specialties ===");
for (const s of specs as any[]) console.log(s.id?.slice(0, 8), "|", s.name, "|", s.source, "|", s.active);

const slots = await q("clinic_slots", "id,professional_id,specialty_id,service,starts_at,status,source");
console.log("\n=== slots futuros ===");
const now = new Date().toISOString();
for (const s of (slots as any[]).filter(x => x.status === "AVAILABLE" && x.starts_at > now)) {
  console.log((s.starts_at || "").slice(0, 16), "| prof:", (s.professional_id || "").slice(0, 8), "| spec:", (s.specialty_id || "").slice(0, 8), "|", s.service, "|", s.source);
}
