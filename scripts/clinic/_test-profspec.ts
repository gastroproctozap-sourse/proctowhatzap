// Teste funcional do gerenciamento de especialidades e vínculos
// médico × especialidade. Cria registros claramente identificados
// (prefixo "ZZTESTE-") e os remove ao final; snapshot DEMO antes/depois.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const q = async (path: string, init?: RequestInit) =>
  (await fetch(`${BASE}/rest/v1/${path}`, { headers: H, ...init })).json();

const results: string[] = [];
const ok = (name: string, cond: boolean, extra = "") => {
  results.push(`${cond ? "PASS" : "FAIL"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) process.exitCode = 1;
};

async function run() {
  const { createCatalogItem, linkProfessionalSpecialty, unlinkProfessionalSpecialty } =
    await import("../../src/lib/clinic/slot-agenda");
  const tag = `ZZTESTE-${Date.now()}`;
  // Snapshots DEMO antes
  const demoLinksBefore = await q("clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&select=id&attributes->>fixtureOnly=eq.true");
  const specsBefore = await q("clinic_catalog_items?kind=eq.SPECIALTY&select=id");

  const med = (await q("clinic_catalog_items?kind=eq.PROFESSIONAL&source=eq.XCLINIC&source_id=eq.MED:1&select=id,name&limit=1"))[0];
  ok("médico real MED:1 localizado", !!med, med?.name);
  if (!med) return;

  const specA = await createCatalogItem({ kind: "SPECIALTY", name: `${tag}-A`, actorId: "test" });
  const specB = await createCatalogItem({ kind: "SPECIALTY", name: `${tag}-B`, actorId: "test" });
  ok("especialidades de teste criadas", specA.created && specB.created);
  const createdLinkIds: string[] = [];
  const createdSpecIds = [specA.item.id as string, specB.item.id as string];

  try {
    // 1. Vincular médico real à especialidade A como padrão
    const l1 = await linkProfessionalSpecialty({ professionalId: med.id, specialtyId: specA.item.id as string, padrao: true, actorId: "test" });
    createdLinkIds.push((l1.item as { id: string }).id);
    ok("vínculo A criado", l1.created === true);

    // 2. Persistência consultável no Supabase
    const persisted = await q(`clinic_catalog_items?id=eq.${createdLinkIds[0]}&select=id,professional_id,specialty_id,attributes`);
    ok("vínculo persistido (médico + padrao=S)", persisted[0]?.professional_id === med.id && persisted[0]?.attributes?.padrao === "S");

    // 3. Segundo vínculo não-padrão
    const l2 = await linkProfessionalSpecialty({ professionalId: med.id, specialtyId: specB.item.id as string, padrao: false, actorId: "test" });
    createdLinkIds.push((l2.item as { id: string }).id);
    ok("vínculo B criado", l2.created === true);

    // 4. Dedup: mesmo par retorna existente, sem duplicar
    const dup = await linkProfessionalSpecialty({ professionalId: med.id, specialtyId: specA.item.id as string, padrao: true, actorId: "test" });
    ok("dedup não duplica par", dup.created === false && dup.item.id === createdLinkIds[0]);

    // 5. Alterar padrão: promover B → A deve virar 'N'
    await linkProfessionalSpecialty({ professionalId: med.id, specialtyId: specB.item.id as string, padrao: true, actorId: "test" });
    const links = await q(`clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&professional_id=eq.${med.id}&select=id,specialty_id,attributes`);
    const mine = links.filter((l: { specialty_id: string }) => createdSpecIds.includes(l.specialty_id));
    ok("único padrão por médico", mine.filter((l: { attributes?: { padrao?: string } }) => l.attributes?.padrao === "S").length === 1);
    ok("B virou padrão", mine.find((l: { specialty_id: string }) => l.specialty_id === specB.item.id)?.attributes?.padrao === "S");
    ok("A rebaixado para N", mine.find((l: { specialty_id: string }) => l.specialty_id === specA.item.id)?.attributes?.padrao === "N");

    // 6. Idempotência: repetir padrao=true não altera nada
    await linkProfessionalSpecialty({ professionalId: med.id, specialtyId: specB.item.id as string, padrao: true, actorId: "test" });
    const links2 = await q(`clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&professional_id=eq.${med.id}&select=specialty_id,attributes`);
    ok("idempotente: padrão estável", links2.filter((l: { specialty_id: string; attributes?: { padrao?: string } }) => l.attributes?.padrao === "S" && createdSpecIds.includes(l.specialty_id)).length === 1);
  } finally {
    // Limpeza limitada aos registros criados nesta execução
    for (const id of createdLinkIds) await unlinkProfessionalSpecialty(id).catch(() => {});
    for (const id of createdSpecIds) {
      await fetch(`${BASE}/rest/v1/clinic_catalog_items?id=eq.${id}`, { method: "DELETE", headers: H });
    }
  }

  // Snapshots DEMO depois
  const demoLinksAfter = await q("clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&select=id&attributes->>fixtureOnly=eq.true");
  const specsAfter = await q("clinic_catalog_items?kind=eq.SPECIALTY&select=id");
  ok("vínculos DEMO intactos", JSON.stringify(demoLinksBefore.map((x: { id: string }) => x.id).sort()) === JSON.stringify(demoLinksAfter.map((x: { id: string }) => x.id).sort()));
  ok("especialidades DEMO intactas", specsBefore.length === specsAfter.length, `${specsBefore.length} → ${specsAfter.length}`);
  const leftover = await q("clinic_catalog_items?name=like.ZZTESTE-*&select=id");
  ok("nenhum registro de teste restante", leftover.length === 0, `${leftover.length} restantes`);
}

run()
  .catch(e => { results.push(`FAIL exceção — ${e?.message ?? e}`); process.exitCode = 1; })
  .finally(() => { console.log(results.join("\n")); });
