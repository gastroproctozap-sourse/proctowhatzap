import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const { store } = await import("../../src/lib/supabase/store.ts");
const slots = await store<any[]>(`clinic_slots?select=id,source,status,starts_at,professional_id&source=eq.XCLINIC&starts_at=gte.2026-12-04T03:00:00Z&starts_at=lt.2026-12-05T03:00:00Z&limit=8&order=starts_at.asc`, { method: "GET" }).catch(e => ({ err: String(e) }));
console.log("TODAY:", JSON.stringify(slots).slice(0, 1500));
await new Promise(r => setTimeout(r, 100)); process.exit(0);
