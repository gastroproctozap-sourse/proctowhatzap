const url = process.env.SUPABASE_URL!;
const key = process.env.SUPABASE_SECRET_KEY!;
const h = { apikey: key, Authorization: `Bearer ${key}` };

async function main() {
  // Solicitação com protocolo CDA6C45A
  const reqs = await (await fetch(`${url}/rest/v1/clinic_appointment_requests?select=id,status,patient_id,slot_id,created_at&order=created_at.desc&limit=5`, { headers: h })).json();
  console.log("requests:", JSON.stringify(reqs, null, 1));
  // Últimas mensagens da conversa ativa
  const convs = await (await fetch(`${url}/rest/v1/ai_conversations?select=id,title,updated_at&order=updated_at.desc&limit=3`, { headers: h })).json();
  for (const c of convs ?? []) {
    const msgs = await (await fetch(`${url}/rest/v1/ai_messages?conversation_id=eq.${c.id}&select=role,content,created_at&order=created_at.desc&limit=14`, { headers: h })).json();
    console.log(`--- ${c.id} ---`);
    for (const m of (msgs ?? []).reverse()) console.log(`[${m.created_at?.slice(11, 19)}][${m.role}] ${String(m.content).slice(0, 220).replace(/\n/g, " | ")}`);
  }
}
main().catch(e => { console.error(e); process.exit(1); });
