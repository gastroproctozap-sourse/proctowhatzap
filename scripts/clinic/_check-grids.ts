import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
async function all<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let off = 0; ; off += 1000) {
    const r = await fetch(`${BASE}/rest/v1/${path}${path.includes("?") ? "&" : "?"}offset=${off}&limit=1000`, { headers: H });
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) break;
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}
const NAMES: Record<string, string> = {
  "e68c7684-ad3f-4824-95f5-ad85621c7d76": "Nazareno",
  "e9c49514-aa59-4f29-b5b6-e2d3898d16c5": "Daniel",
  "90a84872-8210-4336-b6bb-91c52874f17a": "Acacio",
};
const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"];
function localParts(iso: string) {
  const d = new Date(Date.parse(iso) - 3 * 3600_000);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
async function main() {
  const slots = await all<{ professional_id: string; starts_at: string; status: string; source_book_id: string | null; source_schedule_id: string | null }>(
    "clinic_slots?select=professional_id,starts_at,status,source_book_id,source_schedule_id&source=eq.XCLINIC&status=neq.CANCELLED&professional_id=not.is.null&starts_at=gte." + new Date().toISOString() + "&limit=10000");
  console.log("slots:", slots.length);
  // por prof+weekday+date: min..max e qtd
  const byDate = new Map<string, { min: number; max: number; n: number; book: string }>();
  for (const s of slots) {
    const { date, weekday, minutes } = localParts(s.starts_at);
    const key = `${NAMES[s.professional_id] ?? s.professional_id.slice(0, 8)}|${WD[weekday]}|${date}`;
    const g = byDate.get(key) ?? { min: 9999, max: -1, n: 0, book: `${s.source_book_id}/${s.source_schedule_id}` };
    g.min = Math.min(g.min, minutes); g.max = Math.max(g.max, minutes); g.n++;
    byDate.set(key, g);
  }
  // resume por prof+weekday: faixa de min e max observados
  const agg = new Map<string, { minLo: number; maxHi: number; dates: number; minFirst: number; maxLast: number }>();
  for (const [k, g] of byDate) {
    const pw = k.split("|").slice(0, 2).join("|");
    const a = agg.get(pw) ?? { minLo: 9999, maxHi: -1, dates: 0, minFirst: 9999, maxLast: -1 };
    a.minLo = Math.min(a.minLo, g.min); a.maxHi = Math.max(a.maxHi, g.max);
    a.minFirst = Math.min(a.minFirst, g.min); a.maxLast = Math.max(a.maxLast, g.max);
    a.dates++;
    agg.set(pw, a);
  }
  const mm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  for (const [k, a] of [...agg.entries()].sort()) {
    console.log(`${k}: ${a.dates} dias | 1º horário ${mm(a.minFirst)} último ${mm(a.maxLast)} | faixa observada ${mm(a.minLo)}-${mm(a.maxHi)}`);
  }
  // amostra de dias distintos para um prof
  console.log("\n== amostras por data (Nazareno) ==");
  let c = 0;
  for (const [k, g] of [...byDate.entries()].sort()) {
    if (!k.startsWith("Nazareno") || c++ > 15) break;
    console.log(` ${k.split("|")[2]} ${WD[localParts("2026-01-01T00:00:00-03:00").weekday]} ${mm(g.min)}-${mm(g.max)} n=${g.n} book=${g.book}`);
  }
}
main();
