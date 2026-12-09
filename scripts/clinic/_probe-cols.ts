import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");

import { store, scope } from "../../src/lib/supabase/store";

async function probe(table: string, col: string) {
  try {
    await store<unknown[]>(table + "?" + scope({ select: col, limit: "1" }), { method: "GET" });
    return true;
  } catch (e) {
    return String(e).slice(0, 160);
  }
}

async function main() {
  const r = await Promise.all([
    probe("clinic_schedule_rules", "valid_from"),
    probe("clinic_slot_classifications", "duration_minutes"),
  ]);
  console.log(JSON.stringify(r, null, 2));
}

void main();
