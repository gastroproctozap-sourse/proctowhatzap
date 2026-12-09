import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

// Backup pré-migração: snapshot do schema (OpenAPI do PostgREST) + dump
// completo das tabelas clinic_* via REST. Somente leitura.

const SUPABASE_URL = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const CLINIC = process.env.CLINIC_TENANT_ID!;

const TABLES = [
  "clinic_patients", "clinic_catalog_items", "clinic_slots", "clinic_appointments",
  "clinic_appointment_requests", "clinic_attendance_results", "clinic_sync_state",
  "clinic_sync_log",
];

async function get(p: string) {
  const res = await fetch(new URL(`/rest/v1/${p}`, SUPABASE_URL), {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Accept-Profile": "public" },
  });
  if (!res.ok) throw new Error(`${p} → ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function main() {
  const dir = path.join(process.cwd(), "data", "supabase-backup-pre-dynamic-agenda");
  mkdirSync(dir, { recursive: true });

  // 1) Schema snapshot via OpenAPI root
  const spec = await get("");
  writeFileSync(path.join(dir, "openapi.json"), JSON.stringify(spec, null, 2));
  const defs = Object.keys(spec?.definitions ?? spec?.components?.schemas ?? {});
  console.log("SCHEMA_DEFS", defs.length, defs.filter(d => d.startsWith("clinic_")).join(","));

  // 2) Dump das tabelas clinic_*
  const counts: Record<string, number> = {};
  for (const t of TABLES) {
    try {
      const rows = await get(`${t}?clinic_id=eq.${CLINIC}&select=*`);
      writeFileSync(path.join(dir, `${t}.json`), JSON.stringify(rows, null, 2));
      counts[t] = Array.isArray(rows) ? rows.length : -1;
      console.log("DUMP", t, counts[t]);
    } catch (e) {
      console.log("DUMP_FAIL", t, e instanceof Error ? e.message : e);
      counts[t] = -1;
    }
  }
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({
    project: new URL(SUPABASE_URL).hostname,
    clinicId: CLINIC,
    at: new Date().toISOString(),
    tables: counts,
  }, null, 2));
  console.log("BACKUP_DIR", dir);
}
main().catch(e => { console.error(e); process.exit(1); });
