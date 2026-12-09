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
function gcd(a: number, b: number): number { while (b) { const t = b; b = a % b; a = t; } return a; }
function localParts(iso: string) {
  const d = new Date(Date.parse(iso) - 3 * 3600_000);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
async function main() {
  const slots = await all<{ professional_id: string; starts_at: string; status: string }>(
    "clinic_slots?select=professional_id,starts_at,status&source=eq.XCLINIC&status=neq.CANCELLED&professional_id=not.is.null&starts_at=gte." + new Date().toISOString() + "&limit=10000");
  // GCD por (prof, weekday, date)
  const perDate = new Map<string, Set<number>>();
  for (const s of slots) {
    const { date, weekday, minutes } = localParts(s.starts_at);
    const key = `${NAMES[s.professional_id]}|wd${weekday}|${date}`;
    const set = perDate.get(key) ?? new Set<number>();
    set.add(minutes); perDate.set(key, set);
  }
  const dist: Record<string, Record<number, number>> = {};
  for (const [k, mins] of perDate) {
    const sorted = [...mins].sort((a, b) => a - b);
    let g = 0;
    for (let i = 1; i < sorted.length; i++) g = g ? gcd(g, sorted[i] - sorted[i - 1]) : sorted[i] - sorted[i - 1];
    const pw = k.split("|").slice(0, 2).join("|");
    dist[pw] = dist[pw] ?? {};
    dist[pw][g] = (dist[pw][g] ?? 0) + 1;
  }
  for (const [pw, d] of Object.entries(dist).sort()) {
    console.log(pw, JSON.stringify(d));
  }
}
main();
