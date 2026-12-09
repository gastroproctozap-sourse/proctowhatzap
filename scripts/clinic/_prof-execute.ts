// LIMPEZA PROF — EXECUÇÃO AUTORIZADA. Sem backup, sem CASCADE.
const H = { apikey: process.env.SUPABASE_SECRET_KEY!, Authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json", Prefer: "return=representation" };
const BASE = process.env.SUPABASE_URL!;

const LEGACY_PROF = [
  "5a314a1f-99e4-4454-9053-b5842c5701ea", "0a86450c-f408-4f2e-9063-c29147ba4366",
  "259630d9-333b-47e4-997b-2f7b175bfc43", "9bf640d8-fb0f-4fb8-8785-b22585fb4e85",
  "21ee4436-f44e-4be0-ae14-011063c07147", "ab63fe8c-62e4-4a83-8d8d-cf92b2e1c681",
  "392b0aef-a952-4f57-9e39-35039412b4b3",
];
const LEGACY_SPEC = [
  "6f337c6a-deca-4bc9-be60-bfd60f4e7c17", "a5e1f106-0489-4808-9de8-452d2da59d1e",
  "5bd3e9ce-b897-4c51-ad4b-05e19ba122c7", "ef13b849-157a-4e7e-8114-60b530f1302d",
];
const REQUEST_IDS = [
  "a820b521-5d89-4f14-9b24-0912e26f04e0", "930e14af-397f-4d1e-a613-146f272b8342",
  "3d9931b8-c07b-40a9-ae90-522853929954", "40cf7cbe-c6ef-4b0d-b377-63fd9057f516",
  "f811f309-b289-4ce0-9f12-c88bd579515f", "cda6c45a-5c9b-4705-b865-eb52bb630e49",
  "4f93fe1f-cba6-417f-b874-ec09bfe47045", "0f8d7d78-719c-49d4-94c4-e0078d86012a",
  "48071b5a-4309-41a0-8faf-eb1729a147d3", "411815d4-0c24-4415-bbcf-aa626b63cfaf",
];
const APPT_IDS = [
  "cc171b77-bb4b-445a-a211-ee5bbaab7d87", "75603246-7ccf-4011-ad86-2ce10fdd74c5",
  "76ee30f7-bf44-4fca-874a-c54b3cf5fa74", "5d0c0e42-2f35-4ae1-94e9-0fc4191b152a",
  "a9c7733e-0b36-4e4b-b733-2b689f869645",
];
const CLASS_IDS = [
  "560f5802-0c8e-4a71-a89b-37d058ce7a57", "f9d45bc5-3250-4b6f-aed6-747340259cac",
  "b5846f66-9f55-492a-b6f5-745b263c39c7", "ae51ad0d-2641-479c-9bab-a46272e753c8",
  "73620adb-b63d-464d-824c-17359423014d", "e24e193c-1e72-4f0a-9466-a4d9d7b88ed0",
];
const WAAGK_SLOT_IDS = [
  "1dff97a1-1fad-4baa-9a03-2ebf4e94669b", "c59ae16c-82cd-454b-87de-6e0bc907dd6f",
  "64be9a46-c4ab-4d95-be17-4b69ac5f06e9", "6acbc117-7b96-478c-a807-147bf25266fc",
  "bc8b8cc0-2beb-4a0d-bbad-a4f0f6cd3173", "99a9eddb-ec18-4860-b8f0-67203dd50b81",
];
const RULE_IDS = [
  "7894b30e-abdc-4096-bf4d-915d1ef78cd0", "23be02bc-fed2-47fb-839a-d2fc1ec9037e",
  "dbd2805a-4cf1-4db6-b04a-a64248603042", "94743a83-1ef1-48df-befa-fd03978b718f",
];
const CATALOG_IDS = [...LEGACY_PROF, ...LEGACY_SPEC];

const inList = (ids: string[]) => `in.(${ids.join(",")})`;

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}/rest/v1/${path}`, {
    method, headers: H, body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function count(path: string) {
  const res = await fetch(`${BASE}/rest/v1/${path}`, { headers: { apikey: H.apikey, Authorization: H.Authorization, Prefer: "count=exact", Range: "0-0" } });
  const cr = res.headers.get("content-range");
  return cr ? parseInt(cr.split("/")[1], 10) : -1;
}

async function main() {
  const step = process.argv[2];
  if (step === "update-prof") {
    const r = await req("PATCH", `clinic_slots?professional_id=in.(${LEGACY_PROF.join(",")})`, { professional_id: null });
    console.log("UPDATE professional_id->NULL rows:", Array.isArray(r) ? r.length : r);
    console.log("restantes c/ prof legado:", await count(`clinic_slots?professional_id=in.(${LEGACY_PROF.join(",")})&select=id`));
  } else if (step === "update-spec") {
    const r = await req("PATCH", `clinic_slots?specialty_id=in.(${LEGACY_SPEC.join(",")})`, { specialty_id: null });
    console.log("UPDATE specialty_id->NULL rows:", Array.isArray(r) ? r.length : r);
    console.log("restantes c/ spec legado:", await count(`clinic_slots?specialty_id=in.(${LEGACY_SPEC.join(",")})&select=id`));
  } else if (step === "delete") {
    for (const [table, ids] of [
      ["clinic_appointment_requests", REQUEST_IDS],
      ["clinic_appointments", APPT_IDS],
      ["clinic_slot_classifications", CLASS_IDS],
      ["clinic_slots", WAAGK_SLOT_IDS],
      ["clinic_schedule_rules", RULE_IDS],
      ["clinic_catalog_items", CATALOG_IDS],
    ] as const) {
      const r = await req("DELETE", `${table}?id=${inList([...ids])}`, null);
      console.log(`DELETE ${table}:`, Array.isArray(r) ? r.length : r, "| restantes:", await count(`${table}?id=${inList([...ids])}&select=id`));
    }
  } else if (step === "verify") {
    for (const t of ["clinic_appointment_requests", "clinic_appointments", "clinic_slot_classifications", "clinic_slots", "clinic_schedule_rules", "clinic_catalog_items", "clinic_patients"]) {
      console.log(t, "=", await count(`${t}?select=id`));
    }
    console.log("slots XCLINIC_DEMO:", await count(`clinic_slots?source=eq.XCLINIC_DEMO&select=id`));
    console.log("slots WAAGK:", await count(`clinic_slots?source=eq.WA_AKG&select=id`));
    console.log("catalog PROFESSIONAL:", await count(`clinic_catalog_items?kind=eq.PROFESSIONAL&select=id`));
    console.log("catalog SPECIALTY:", await count(`clinic_catalog_items?kind=eq.SPECIALTY&select=id`));
    console.log("slots c/ prof legado:", await count(`clinic_slots?professional_id=in.(${LEGACY_PROF.join(",")})&select=id`));
    console.log("slots c/ spec legado:", await count(`clinic_slots?specialty_id=in.(${LEGACY_SPEC.join(",")})&select=id`));
  } else {
    console.log("uso: update-prof | update-spec | delete | verify");
  }
}
main().catch(e => { console.error("FALHA:", e.message); process.exit(1); });
