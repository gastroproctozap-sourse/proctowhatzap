import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
const BASE = process.env.SUPABASE_URL!;
const KEY = process.env.SUPABASE_SECRET_KEY!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}` };
const q = async (p: string) => (await fetch(`${BASE}/rest/v1/${p}`, { headers: H })).json();
async function main() {
  const med = await q("clinic_catalog_items?kind=eq.PROFESSIONAL&source=eq.XCLINIC&source_id=eq.MED:1&select=id,name");
  console.log("MED:1:", JSON.stringify(med));
  if (!med[0]) return;
  const links = await q(`clinic_catalog_items?kind=eq.PROFESSIONAL_SPECIALTY&professional_id=eq.${med[0].id}&select=id,name,specialty_id,attributes`);
  console.log("links:", JSON.stringify(links));
  const specs = await q(`clinic_catalog_items?id=in.(${links.map((l: { specialty_id: string }) => l.specialty_id).join(",")})&select=id,name,source`);
  console.log("specialties:", JSON.stringify(specs));
  const slots = await q(`clinic_slots?source=eq.XCLINIC&professional_id=eq.${med[0].id}&select=id,specialty_id,service,status&limit=10`);
  console.log("xclinic slots sample:", JSON.stringify(slots));
  const cls = await q("clinic_slot_classifications?select=slot_id,classification,procedure_id&limit=5");
  console.log("classifications sample:", JSON.stringify(cls));
}
main();
