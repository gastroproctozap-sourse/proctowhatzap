require('@next/env').loadEnvConfig(process.cwd());
const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY;
const pub = process.env.SUPABASE_PUBLISHABLE_KEY;
const clinic = process.env.CLINIC_TENANT_ID;
if (!base || !key || !clinic) { console.error('env incompleto'); process.exit(1); }
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const pubHeaders = { apikey: pub, Authorization: `Bearer ${pub}` };

async function rest(path, opts = {}, h = headers) {
  const r = await fetch(new URL(`/rest/v1/${path}`, base), { ...opts, headers: { ...h, ...(opts.headers || {}) }, signal: AbortSignal.timeout(20000) });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
const rpc = (name, body) => rest(`rpc/${name}`, { method: 'POST', body: JSON.stringify(body) });
const results = [];
const check = (name, ok, extra = '') => { results.push([name, ok]); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`); };

(async () => {
  console.log(`Projeto: ${base} | clinic: ${clinic}`);

  // 1. Tabelas
  const tables = ['clinic_patients','clinic_catalog_items','clinic_slots','clinic_appointments','clinic_appointment_requests','clinic_attendance_results','clinic_sync_state','clinic_sync_log'];
  for (const t of tables) {
    const r = await rest(`${t}?select=*&limit=0`);
    check(`tabela ${t}`, r.status === 200, `HTTP ${r.status}`);
  }

  // 2. RLS: chave pública (anon) não pode ler
  const anon = await rest('clinic_patients?select=*&limit=1', {}, pubHeaders);
  check('anon bloqueado em clinic_patients', anon.status !== 200 || (Array.isArray(anon.data) && anon.data.length === 0), `HTTP ${anon.status}`);

  // 3. RPC upsert paciente WA_AKG (dados fictícios de validação)
  const p1 = await rpc('clinic_upsert_patient', { p_clinic: clinic, p_source: 'WA_AKG', p_source_patient_id: null, p_full_name: 'Teste Etapa2 Maria', p_phone: '(11) 97777-6666', p_document: '111.222.333-44', p_birth_date: null, p_identification_state: 'UNVERIFIED', p_metadata: { validacao: 'etapa2' } });
  check('upsert paciente WA_AKG', p1.status === 200 && p1.data?.id, JSON.stringify(p1.data).slice(0, 120));
  const pid = p1.data?.id;

  // 4. Dedup: mesma pessoa, formatos diferentes
  const p2 = await rpc('clinic_upsert_patient', { p_clinic: clinic, p_source: 'WA_AKG', p_source_patient_id: null, p_full_name: 'Teste Etapa2 Maria', p_phone: '11977776666', p_document: '11122233344', p_birth_date: null, p_identification_state: 'UNVERIFIED', p_metadata: {} });
  check('dedup mesma pessoa', p2.status === 200 && p2.data?.id === pid, `id igual: ${p2.data?.id === pid}`);

  // 5. Pessoa distinta mesmo telefone
  const p3 = await rpc('clinic_upsert_patient', { p_clinic: clinic, p_source: 'WA_AKG', p_source_patient_id: null, p_full_name: 'Teste Etapa2 João', p_phone: '11977776666', p_document: '555.666.777-88', p_birth_date: null, p_identification_state: 'UNVERIFIED', p_metadata: {} });
  check('pessoas distintas mesmo telefone', p3.status === 200 && p3.data?.id && p3.data.id !== pid, `id diferente: ${p3.data?.id !== pid}`);

  // 6. Catálogo + slot para testar solicitação
  const spec = await rest('clinic_catalog_items?on_conflict=clinic_id,kind,source,source_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify({ clinic_id: clinic, kind: 'SPECIALTY', source: 'XCLINIC', source_id: 'E2-SPEC-1', name: 'Teste Etapa2 Especialidade' }) });
  const specId = spec.data?.[0]?.id;
  check('catalog specialty upsert', spec.status === 200 || spec.status === 201 && specId, `HTTP ${spec.status}`);
  const prof = await rest('clinic_catalog_items?on_conflict=clinic_id,kind,source,source_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify({ clinic_id: clinic, kind: 'PROFESSIONAL', source: 'XCLINIC', source_id: 'E2-PROF-1', name: 'Teste Etapa2 Dr' }) });
  const profId = prof.data?.[0]?.id;
  const slot = await rest('clinic_slots?on_conflict=clinic_id,source,source_slot_key', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' }, body: JSON.stringify({ clinic_id: clinic, source: 'XCLINIC', source_slot_key: 'E2-SLOT-1', professional_id: profId, specialty_id: specId, service: 'Teste Etapa2 Consulta', starts_at: new Date(Date.now() + 86400000).toISOString(), status: 'AVAILABLE' }) });
  const slotId = slot.data?.[0]?.id;
  check('slot upsert', slot.status === 200 || slot.status === 201 && slotId, `HTTP ${slot.status}`);

  // 7. clinic_list_slots RPC
  const slots = await rpc('clinic_list_slots', { p_clinic: clinic, p_specialty_id: specId, p_from: null, p_to: null, p_status: 'AVAILABLE', p_limit: 10 });
  check('RPC clinic_list_slots', slots.status === 200 && Array.isArray(slots.data) && slots.data.length > 0, `${slots.data?.length} slots`);

  // 8. Solicitação pendente + idempotência
  const req1 = await rpc('clinic_request_appointment', { p_clinic: clinic, p_patient_id: pid, p_slot_id: slotId, p_modality: 'CONVENIO', p_consultation_type: 'PRIMEIRA', p_specialty_id: specId, p_professional_id: profId, p_idempotency_key: 'e2-idem-1', p_attendance_context: { teste: 'etapa2' }, p_conflict_note: null });
  check('request PENDING', req1.status === 200 && req1.data?.status === 'PENDING', JSON.stringify(req1.data).slice(0, 140));
  const req2 = await rpc('clinic_request_appointment', { p_clinic: clinic, p_patient_id: pid, p_slot_id: slotId, p_modality: 'CONVENIO', p_consultation_type: 'PRIMEIRA', p_specialty_id: specId, p_professional_id: profId, p_idempotency_key: 'e2-idem-1', p_attendance_context: {}, p_conflict_note: null });
  check('request idempotente', req2.status === 200 && req2.data?.id === req1.data?.id && req2.data?.idempotent === true, `idem=${req2.data?.idempotent}`);

  // 9. Concorrência real: 8 chamadas simultâneas mesma chave nova
  const conc = await Promise.all(Array.from({ length: 8 }, () =>
    rpc('clinic_request_appointment', { p_clinic: clinic, p_patient_id: p3.data.id, p_slot_id: slotId, p_modality: 'PARTICULAR', p_consultation_type: 'RETORNO', p_specialty_id: null, p_professional_id: profId, p_idempotency_key: 'e2-conc-1', p_attendance_context: {}, p_conflict_note: null })
  ));
  const concOk = conc.every(c => c.status === 200);
  const concIds = new Set(conc.map(c => c.data?.id));
  check('concorrência 8x mesma chave', concOk && concIds.size === 1, `ids=${concIds.size}`);

  // 10. Resultado de atendimento idempotente
  const ar1 = await rpc('clinic_record_attendance_result', { p_clinic: clinic, p_session_id: 'e2-sess', p_conversation_id: 'e2-conv', p_request_id: req1.data.id, p_patient_id: pid, p_menu_option: '2', p_modality: 'CONVENIO', p_consultation_type: 'PRIMEIRA', p_specialty_id: specId, p_professional_id: profId, p_requested_slot_id: slotId, p_requested_date: null, p_result: 'COMPLETED', p_human_handoff: false, p_idempotency_key: 'e2-evt-1', p_payload: {} });
  const ar2 = await rpc('clinic_record_attendance_result', { p_clinic: clinic, p_session_id: 'e2-sess', p_conversation_id: 'e2-conv', p_request_id: req1.data.id, p_patient_id: pid, p_menu_option: '2', p_modality: 'CONVENIO', p_consultation_type: 'PRIMEIRA', p_specialty_id: specId, p_professional_id: profId, p_requested_slot_id: slotId, p_requested_date: null, p_result: 'COMPLETED', p_human_handoff: false, p_idempotency_key: 'e2-evt-1', p_payload: {} });
  check('attendance result idempotente', ar1.status === 200 && ar2.status === 200 && ar1.data?.id === ar2.data?.id, `idem2=${ar2.data?.idempotent}`);

  // 11. Sync mark
  const sm = await rpc('clinic_sync_mark', { p_clinic: clinic, p_source: 'XCLINIC', p_entity: 'validation', p_batch_id: crypto.randomUUID(), p_status: 'SUCCESS', p_records_in: 1, p_records_upserted: 1, p_records_skipped: 0, p_errors: [], p_divergences: [] });
  check('RPC clinic_sync_mark', sm.status === 200 && sm.data?.ok === true, JSON.stringify(sm.data));

  // 12. RAG intacto
  const rag = await rest('ai_conversations?select=id&limit=1');
  check('RAG ai_conversations intacto', rag.status === 200, `HTTP ${rag.status}`);

  const fails = results.filter(r => !r[1]);
  console.log(`\n=== ${results.length - fails.length}/${results.length} PASS ===`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('ERRO FATAL:', e.message); process.exit(1); });
