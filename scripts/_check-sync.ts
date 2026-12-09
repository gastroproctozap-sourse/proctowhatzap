import { readFileSync } from "node:fs";
for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
async function main() {
  const { getSyncStates, listRequests } = await import("../src/lib/clinic/agenda-store");
  const states = await getSyncStates();
  for (const s of states) console.log(s.source, s.entity, "| status:", s.last_status, "| success:", s.last_success_at);
  const reqs = await listRequests(undefined, 20);
  const byStatus = reqs.reduce((a: Record<string, number>, r: any) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
  console.log("REQUESTS:", reqs.length, JSON.stringify(byStatus));
  const { store, scope } = await import("../src/lib/supabase/store");
  const slots = await store<any[]>(`clinic_slots?${scope({ select: "id", status: "eq.AVAILABLE", limit: "1" })}`, { method: "GET" });
  console.log("SLOTS_AVAILABLE_SAMPLE:", slots.length);
}
main().catch(e => { console.error("ERR", e); process.exit(1); });
