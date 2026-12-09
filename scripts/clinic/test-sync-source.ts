// QA Etapa 3 — cenários de resolução de origem do sync SQL Server.
// Uso: node --env-file=.env --import tsx scripts/clinic/test-sync-source.ts
import { resolveSyncSource } from "../../src/lib/clinic/sync-service";

const ENV_KEYS = ["CLINIC_SYNC_SOURCE", "CLINIC_SQLSERVER_CS"] as const;
const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));

let pass = 0, fail = 0;
function check(name: string, fn: () => void) {
  try { fn(); pass++; console.log(`PASS ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`); }
}
function eq(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`esperado ${expected}, obtido ${actual}`);
}
function throws(fn: () => unknown, part?: string) {
  try { fn(); } catch (e) {
    if (part && !(e instanceof Error && e.message.includes(part))) throw new Error(`erro diferente: ${e instanceof Error ? e.message : e}`);
    return;
  }
  throw new Error("não lançou erro");
}
function setEnv(cs?: string, forced?: string) {
  for (const k of ENV_KEYS) delete process.env[k];
  if (cs !== undefined) process.env.CLINIC_SQLSERVER_CS = cs;
  if (forced !== undefined) process.env.CLINIC_SYNC_SOURCE = forced;
}

// 1. Banco demo sem configuração → XCLINIC_DEMO
setEnv();
check("demo default → XCLINIC_DEMO", () => eq(resolveSyncSource("WhatzapClinicDemo"), "XCLINIC_DEMO"));
check("demo via payload → XCLINIC_DEMO", () => eq(resolveSyncSource("WhatzapClinicDemo"), "XCLINIC_DEMO"));

// 2. Banco oficial comprovado: CS explícita + opt-in
setEnv("Server=clinic-sql;Database=XClinic;Integrated Security=True", "XCLINIC");
check("oficial opt-in → XCLINIC", () => eq(resolveSyncSource("XClinic"), "XCLINIC"));

// 3. CLINIC_SYNC_SOURCE inválido → erro controlado
setEnv(undefined, "WA_AKG");
check("WA_AKG → erro", () => throws(() => resolveSyncSource("WhatzapClinicDemo"), "inválido"));
setEnv(undefined, "QUALQUER_COISA");
check("valor arbitrário → erro", () => throws(() => resolveSyncSource("WhatzapClinicDemo"), "inválido"));

// 4. Override divergente do banco → bloqueio
setEnv("Server=.;Database=WhatzapClinicDemo;Integrated Security=True", "XCLINIC");
check("XCLINIC forçado em banco demo → erro", () => throws(() => resolveSyncSource("WhatzapClinicDemo"), "diverge"));
setEnv("Server=.;Database=XClinicReal;Integrated Security=True", "XCLINIC_DEMO");
check("DEMO forçado em banco oficial → erro", () => throws(() => resolveSyncSource("XClinicReal"), "diverge"));

// 5. Banco desconhecido sem opt-in → nunca oficial
setEnv("Server=.;Database=BancoDesconhecido;Integrated Security=True");
check("desconhecido sem override → erro", () => throws(() => resolveSyncSource("BancoDesconhecido"), "não classificado"));

// 6. Oficial sem CLINIC_SQLSERVER_CS → erro
setEnv(undefined, "XCLINIC");
// payload diz banco não-demo, mas sem CS configurada
check("XCLINIC sem CS → erro", () => throws(() => resolveSyncSource("XClinicOficial"), "CLINIC_SQLSERVER_CS"));

// 7. Demo via CS explícita continua DEMO
setEnv("Server=.;Database=WhatzapClinicDemo;Integrated Security=True");
check("demo via CS → XCLINIC_DEMO", () => eq(resolveSyncSource(), "XCLINIC_DEMO"));

for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
