import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

// Desativa profissionais XCLINIC_DEMO (fixtures de teste) e suas
// regras de programação — o bot passa a ofertar somente a agenda real
// do XClinic. Reversível: basta PATCH active=true nos mesmos ids.

const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const C = process.env.CLINIC_TENANT_ID!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init?.headers ?? {}) } });
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}

async function main() {
  const profs = await api<Array<{ id: string; name: string }>>(
    `clinic_catalog_items?clinic_id=eq.${C}&kind=eq.PROFESSIONAL&source=eq.XCLINIC_DEMO&active=eq.true&select=id,name`,
  );
  console.log(`profissionais XCLINIC_DEMO ativos: ${profs.length}`);
  for (const p of profs) console.log(`  ${p.name}`);
  if (!profs.length) return;

  const ids = profs.map(p => p.id);
  const patchedProfs = await api<Array<{ id: string }>>(
    `clinic_catalog_items?id=in.(${ids.join(",")})`,
    { method: "PATCH", body: JSON.stringify({ active: false }) },
  );
  console.log(`profissionais desativados: ${patchedProfs.length}`);

  // Regras de programação desses profissionais também desativadas —
  // sem regra ativa, nenhum slot real/gerado é classificado para eles.
  const rules = await api<Array<{ id: string }>>(
    `clinic_schedule_rules?clinic_id=eq.${C}&professional_id=in.(${ids.join(",")})&active=eq.true&select=id`,
  );
  if (rules.length) {
    const patchedRules = await api<Array<{ id: string }>>(
      `clinic_schedule_rules?id=in.(${rules.map(r => r.id).join(",")})`,
      { method: "PATCH", body: JSON.stringify({ active: false }) },
    );
    console.log(`regras desativadas: ${patchedRules.length}`);
  } else {
    console.log("nenhuma regra ativa para desativar");
  }
}
main().catch(e => { console.error("FALHOU:", e); process.exit(1); });
