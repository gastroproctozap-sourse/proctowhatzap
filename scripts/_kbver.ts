const url = process.env.SUPABASE_URL!;
const key = process.env.SUPABASE_SECRET_KEY!;
async function main() {
  const clinic = process.env.KNOWLEDGE_CLINIC_ID || "whatzap-demo";
  const r = await fetch(`${url}/rest/v1/rpc/ai_list_documents`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_clinic: clinic }),
  });
  console.log(r.status, await r.text());
}
main();
