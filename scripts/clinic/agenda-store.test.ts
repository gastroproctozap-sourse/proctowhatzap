import { test } from "node:test";
import assert from "node:assert/strict";
import {
  upsertPatient, findPatientByDocument, findPatientByPhone,
  listCatalog, upsertCatalogItem, listMirrorSlots, upsertSlot,
  requestAppointment, listRequests, getRequest, cancelRequest,
  recordAttendanceResult, recordReceptionEvent, listRequestEvents,
  markSync, getSyncStates,
} from "../../src/lib/clinic/agenda-store";

// Testes do repositório agenda-store com fetch mockado (sem rede).

function mockFetchSequence(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; method: string; body: any; headers: Headers }> = [];
  let i = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body) : null,
      headers: new Headers(init?.headers),
    });
    const r = responses[Math.min(i++, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("agenda-store: configuração e escopo de clínica", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; globalThis.fetch = originalFetch; });
  const originalFetch = globalThis.fetch;

  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  await t.test("upsertPatient chama RPC clinic_upsert_patient com escopo", async () => {
    const { calls, restore } = mockFetchSequence([{ body: { id: "p1", identification_state: "UNVERIFIED", source: "WA_AKG" } }]);
    try {
      const result = await upsertPatient({
        source: "WA_AKG", fullName: "Paciente Teste", phone: "5511999990000",
        document: "12345678901", identificationState: "CANDIDATE",
      });
      assert.equal(result.id, "p1");
      assert.equal(calls[0].url, "https://demo-project.supabase.co/rest/v1/rpc/clinic_upsert_patient");
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].body.p_clinic, "whatzap-demo");
      assert.equal(calls[0].body.p_source, "WA_AKG");
      assert.equal(calls[0].body.p_full_name, "Paciente Teste");
      assert.equal(calls[0].headers.get("apikey"), "sb_secret_test");
    } finally { restore(); }
  });

  await t.test("findPatientByDocument filtra por clinic_id e documento", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [{ id: "px", document: "123" }] }]);
    try {
      const p = await findPatientByDocument("123");
      assert.equal(p?.id, "px");
      assert.match(calls[0].url, /clinic_patients\?/);
      assert.match(calls[0].url, /clinic_id=eq\.whatzap-demo/);
      assert.match(calls[0].url, /document=eq\.123/);
    } finally { restore(); }
  });

  await t.test("listMirrorSlots chama RPC clinic_list_slots", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [{ id: "s1", status: "AVAILABLE", starts_at: "2026-11-19T08:00:00-03:00" }] }]);
    try {
      const slots = await listMirrorSlots({ specialtyId: "spec-1", limit: 10 });
      assert.equal(slots.length, 1);
      assert.equal(calls[0].url, "https://demo-project.supabase.co/rest/v1/rpc/clinic_list_slots");
      assert.equal(calls[0].body.p_clinic, "whatzap-demo");
      assert.equal(calls[0].body.p_specialty_id, "spec-1");
      assert.equal(calls[0].body.p_status, "AVAILABLE");
    } finally { restore(); }
  });

  await t.test("requestAppointment envia idempotency_key e modalidade", async () => {
    const { calls, restore } = mockFetchSequence([{ body: { id: "r1", status: "PENDING", idempotent: false } }]);
    try {
      const r = await requestAppointment({
        patientId: "pat-1", slotId: "slot-1", modality: "PARTICULAR",
        consultationType: "PRIMEIRA", idempotencyKey: "idem-123",
        attendanceContext: { sessionId: "s1", conversationId: "c1" },
      });
      assert.equal(r.status, "PENDING");
      assert.equal(calls[0].url, "https://demo-project.supabase.co/rest/v1/rpc/clinic_request_appointment");
      assert.equal(calls[0].body.p_modality, "PARTICULAR");
      assert.equal(calls[0].body.p_idempotency_key, "idem-123");
      assert.equal(calls[0].body.p_consultation_type, "PRIMEIRA");
    } finally { restore(); }
  });

  await t.test("recordAttendanceResult usa request_id como chave default", async () => {
    const { calls, restore } = mockFetchSequence([{ body: { id: "a1", idempotent: false } }]);
    try {
      await recordAttendanceResult({
        sessionId: "s1", conversationId: "c1", requestId: "req-1",
        menuOption: "consultations", result: "COMPLETED",
      });
      assert.equal(calls[0].url, "https://demo-project.supabase.co/rest/v1/rpc/clinic_record_attendance_result");
      assert.equal(calls[0].body.p_session_id, "s1");
      assert.equal(calls[0].body.p_request_id, "req-1");
      assert.equal(calls[0].body.p_idempotency_key, null);
    } finally { restore(); }
  });

  await t.test("markSync registra lote e getSyncStates lê estados", async () => {
    const { calls, restore } = mockFetchSequence([
      { body: { ok: true } },
      { body: [{ source: "SQLSERVER_DEMO", entity: "slots", last_status: "SUCCESS", records_count: 42 }] },
    ]);
    try {
      await markSync({ source: "SQLSERVER_DEMO", entity: "slots", batchId: "b1", status: "SUCCESS", recordsUpserted: 42 });
      assert.equal(calls[0].body.p_status, "SUCCESS");
      assert.equal(calls[0].body.p_records_upserted, 42);
      const states = await getSyncStates();
      assert.equal(states[0].records_count, 42);
      assert.match(calls[1].url, /clinic_sync_state\?/);
      assert.match(calls[1].url, /clinic_id=eq\.whatzap-demo/);
    } finally { restore(); }
  });

  await t.test("upsertCatalogItem usa merge-duplicates para upsert", async () => {
    const { calls, restore } = mockFetchSequence([
      { body: [] },
      { body: [{ id: "cat-1", name: "Gastroenterologia" }] },
    ]);
    try {
      await upsertCatalogItem({ kind: "SPECIALTY", source: "XCLINIC", sourceId: "1", name: "Gastroenterologia" });
      // A primeira chamada é a leitura de attributes existentes (merge
      // server-side); o upsert em si é a segunda.
      assert.match(calls[1].headers.get("prefer") ?? "", /resolution=merge-duplicates/);
      assert.equal(calls[1].body.kind, "SPECIALTY");
      assert.equal(calls[1].body.clinic_id, "whatzap-demo");
    } finally { restore(); }
  });

  await t.test("upsertCatalogItem preserva attributes administrativas no merge", async () => {
    const { calls, restore } = mockFetchSequence([
      { body: [{ id: "cat-1", attributes: { tipo: "X", modalidade: "AMBAS", synonyms: ["a"], adminSuppressed: true }, active: false }] },
      { body: [{ id: "cat-1", name: "Gastroenterologia" }] },
    ]);
    try {
      await upsertCatalogItem({ kind: "SPECIALTY", source: "XCLINIC", sourceId: "1", name: "Gastroenterologia", attributes: { tipo: "Y" } });
      const attrs = calls[1].body.attributes as Record<string, unknown>;
      // Chaves do sync sobrescrevem; chaves administrativas sobrevivem.
      assert.equal(attrs.tipo, "Y");
      assert.equal(attrs.modalidade, "AMBAS");
      assert.deepEqual(attrs.synonyms, ["a"]);
      assert.equal(attrs.adminSuppressed, true);
      // Item suprimido pela recepção nunca é reativado pelo sync.
      assert.equal(calls[1].body.active, false);
    } finally { restore(); }
  });

  await t.test("upsertSlot diferencia slot oficial de solicitação local", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [{ id: "slot-1" }] }]);
    try {
      await upsertSlot({
        source: "SQLSERVER_DEMO", sourceSlotKey: "slot:171",
        startsAt: "2026-11-19T08:00:00-03:00", status: "AVAILABLE",
      });
      await upsertSlot({
        source: "WA_AKG", sourceSlotKey: "local:abc", startsAt: "2026-11-20T10:00:00-03:00",
        status: "AVAILABLE", isLocalRequest: true,
      });
      assert.equal(calls[0].body.is_local_request, false);
      assert.equal(calls[1].body.is_local_request, true);
      assert.equal(calls[1].body.source, "WA_AKG");
    } finally { restore(); }
  });

  await t.test("findPatientByPhone normaliza dígitos", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [] }]);
    try {
      await findPatientByPhone("+55 (11) 99999-0000");
      assert.match(calls[0].url, /phone_digits=eq\.5511999990000/);
    } finally { restore(); }
  });

  await t.test("getRequest busca por id com escopo de clínica", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [{ id: "r9", status: "PENDING" }] }]);
    try {
      const r = await getRequest("r9");
      assert.equal(r?.id, "r9");
      assert.match(calls[0].url, /clinic_appointment_requests\?/);
      assert.match(calls[0].url, /id=eq\.r9/);
      assert.match(calls[0].url, /clinic_id=eq\.whatzap-demo/);
    } finally { restore(); }
  });

  await t.test("cancelRequest só transiciona PENDING/PENDING_SYNC", async () => {
    const { calls, restore } = mockFetchSequence([{ body: [{ id: "r9", status: "CANCELLED" }] }]);
    try {
      const r = await cancelRequest("r9");
      assert.equal(r?.status, "CANCELLED");
      assert.equal(calls[0].method, "PATCH");
      assert.match(calls[0].url, /status=in\./);
      assert.match(decodeURIComponent(calls[0].url), /status=in\.\(PENDING,PENDING_SYNC\)/);
      assert.equal(calls[0].body.status, "CANCELLED");
    } finally { restore(); }
  });

  await t.test("recordReceptionEvent registra ação administrativa idempotente", async () => {
    const { calls, restore } = mockFetchSequence([{ body: { id: "e1", idempotent: false } }]);
    try {
      await recordReceptionEvent({
        requestId: "req-1", patientId: "pat-1", action: "DATA_VERIFIED",
        note: "CPF conferido", actorId: "user-1", actorRole: "STAFF", eventId: "evt-1",
      });
      assert.equal(calls[0].url, "https://demo-project.supabase.co/rest/v1/rpc/clinic_record_attendance_result");
      assert.equal(calls[0].body.p_session_id, "clinic-dashboard");
      assert.equal(calls[0].body.p_request_id, "req-1");
      assert.equal(calls[0].body.p_result, "RECEPTION_DATA_VERIFIED");
      assert.equal(calls[0].body.p_human_handoff, false);
      assert.equal(calls[0].body.p_idempotency_key, "reception:req-1:evt-1");
      assert.equal(calls[0].body.p_payload.action, "DATA_VERIFIED");
      assert.equal(calls[0].body.p_payload.actorId, "user-1");
    } finally { restore(); }
  });

  await t.test("recordReceptionEvent marca handoff humano", async () => {
    const { calls, restore } = mockFetchSequence([{ body: { id: "e2", idempotent: false } }]);
    try {
      await recordReceptionEvent({
        requestId: "req-2", action: "HUMAN_HANDOFF", actorId: "user-1", actorRole: "STAFF",
      });
      assert.equal(calls[0].body.p_human_handoff, true);
      assert.equal(calls[0].body.p_result, "RECEPTION_HUMAN_HANDOFF");
      assert.match(calls[0].body.p_idempotency_key, /^reception:req-2:/);
    } finally { restore(); }
  });

  await t.test("listRequestEvents une eventos admin e WhatsApp sem duplicar", async () => {
    const shared = { id: "e1", session_id: "clinic-dashboard", request_id: "req-1", result: "RECEPTION_RECEIVED", payload: {}, created_at: "2026-11-23T10:00:00Z" };
    const wa = { id: "e2", session_id: "sess-1", request_id: "flow-req", result: "REQUEST_REGISTERED", payload: { requestId: "req-1" }, created_at: "2026-11-23T09:00:00Z" };
    const { calls, restore } = mockFetchSequence([{ body: [shared] }, { body: [shared, wa] }]);
    try {
      const events = await listRequestEvents("req-1");
      assert.equal(events.length, 2);
      assert.equal(events[0].id, "e2"); // ordenado por created_at
      assert.match(calls[0].url, /request_id=eq\.req-1/);
      assert.match(calls[1].url, /payload-%3E%3ErequestId=eq\.req-1|payload->>requestId=eq\.req-1/);
    } finally { restore(); }
  });
});
