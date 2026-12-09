import { test } from "node:test";
import assert from "node:assert/strict";
import {
  matchConfirmation,
  reconcileOfficialConfirmations,
  processConfirmationQueue,
  type ConfirmationDeps,
  type OfficialAppointment,
  type PendingRequest,
} from "../../src/lib/clinic/confirmation-service";

// Testes unitários com deps fake — sem rede/Supabase/WhatsApp.
process.env.CLINIC_WA_AUTO_CONFIRM = "true";

const APPT: OfficialAppointment = {
  id: "appt-1",
  source: "XCLINIC_DEMO",
  source_appointment_key: "AREQ:100",
  slot_id: "slot-1",
  patient_id: "xpat-1",
  status: "CONFIRMED",
  slot: { id: "slot-1", starts_at: "2026-11-25T14:00:00Z", professional_id: "prof-1", specialty_id: "spec-1", status: "BOOKED" },
  patient: { id: "xpat-1", full_name: "Paciente XClinic", phone: "5511999887766", document: "12345678901" },
};

function req(overrides: Partial<PendingRequest> = {}): PendingRequest {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    patient_id: "wapat-1",
    slot_id: "slot-1",
    status: "PENDING",
    specialty_id: "spec-1",
    professional_id: "prof-1",
    patient: { id: "wapat-1", full_name: "Paciente WhatsApp", phone_digits: "5511999887766", document: "123.456.789-01" },
    slot: { id: "slot-1", starts_at: "2026-11-25T14:00:00Z", professional_id: "prof-1", specialty_id: "spec-1", status: "AVAILABLE" },
    ...overrides,
  };
}

test("match: documento igual + mesmo slot => AUTO", () => {
  const m = matchConfirmation(APPT, [req()]);
  assert.equal(m.kind, "AUTO");
  if (m.kind === "AUTO") assert.equal(m.matchedBy, "document");
});

test("match: telefone igual + mesmo slot => AUTO por telefone", () => {
  const r = req();
  r.patient = { ...r.patient!, document: null };
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const m = matchConfirmation(a, [r]);
  assert.equal(m.kind, "AUTO");
  if (m.kind === "AUTO") assert.equal(m.matchedBy, "phone");
});

test("match: mesmo paciente, horário diferente => DIVERGENT", () => {
  const r = req({ slot_id: "slot-2" });
  const m = matchConfirmation(APPT, [r]);
  assert.equal(m.kind, "DIVERGENT");
});

test("match: dois pacientes WA com mesmo telefone => AMBIGUOUS", () => {
  const r1 = req({ id: "req-a", patient_id: "wapat-1", patient: { id: "wapat-1", full_name: "A", phone_digits: "5511999887766", document: null } });
  const r2 = req({ id: "req-b", patient_id: "wapat-2", patient: { id: "wapat-2", full_name: "B", phone_digits: "5511999887766", document: null } });
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const m = matchConfirmation(a, [r1, r2]);
  assert.equal(m.kind, "AMBIGUOUS");
});

test("match: paciente diferente => NONE", () => {
  const r = req({ patient: { id: "wapat-9", full_name: "Outro", phone_digits: "5500000000000", document: "999" } });
  assert.equal(matchConfirmation(APPT, [r]).kind, "NONE");
});

test("match: agendamento CANCELLED => NONE", () => {
  assert.equal(matchConfirmation({ ...APPT, status: "CANCELLED" }, [req()]).kind, "NONE");
});

test("match: documento sintético WA-AKG-<protocolo> vincula somente a solicitação do protocolo", () => {
  // Cenário real: paciente DEMO com documento "WA-AKG-F811F309" e telefone
  // compartilhado com outro paciente WA_AKG — somente F811F309 pode casar.
  const appt = {
    ...APPT,
    patient: { ...APPT.patient!, document: "WA-AKG-11111111", phone: "5511999887766" },
  };
  const target = req({ id: "11111111-1111-4111-8111-111111111111" });
  const otherSamePhone = req({
    id: "22222222-2222-4222-8222-222222222222",
    patient_id: "wapat-2",
    slot_id: "slot-1",
    patient: { id: "wapat-2", full_name: "Evaldo", phone_digits: "5511999887766", document: null },
  });
  const m = matchConfirmation(appt, [target, otherSamePhone]);
  assert.equal(m.kind, "AUTO");
  if (m.kind === "AUTO") {
    assert.equal(m.request.id, "11111111-1111-4111-8111-111111111111");
    assert.equal(m.matchedBy, "protocol");
  }
});

test("match: protocolo divergente no documento sintético => NONE mesmo com telefone igual", () => {
  const appt = {
    ...APPT,
    patient: { ...APPT.patient!, document: "WA-AKG-99999999" },
  };
  const r = req(); // id 11111111...
  assert.equal(matchConfirmation(appt, [r]).kind, "NONE");
});

test("match: documento sintético não é comparado por dígitos como CPF", () => {
  const appt = {
    ...APPT,
    patient: { ...APPT.patient!, document: "WA-AKG-F811F309" },
  };
  // documento WA cujos dígitos colidiriam com os do sintético ("811309")
  const r = req({ patient: { id: "wapat-1", full_name: "X", phone_digits: "000", document: "811309" } });
  assert.equal(matchConfirmation(appt, [r]).kind, "NONE");
});

test("match: protocolo WA-AKG na observação do slot vincula a solicitação exata", () => {
  // Recepção gravou "WA-AKG-11111111" na observação do horário no XClinic.
  const appt = { ...APPT, slotObs: "Reserva pelo WhatsApp WA-AKG-11111111" };
  const target = req({ id: "11111111-1111-4111-8111-111111111111" });
  const otherSamePhone = req({
    id: "22222222-2222-4222-8222-222222222222",
    patient_id: "wapat-2",
    patient: { id: "wapat-2", full_name: "Evaldo", phone_digits: "5511999887766", document: null },
  });
  const m = matchConfirmation(appt, [target, otherSamePhone]);
  assert.equal(m.kind, "AUTO");
  if (m.kind === "AUTO") {
    assert.equal(m.request.id, "11111111-1111-4111-8111-111111111111");
    assert.equal(m.matchedBy, "protocol");
  }
});

test("match: observação com protocolo divergente => NONE mesmo com documento igual", () => {
  const appt = { ...APPT, slotObs: "WA-AKG-99999999" };
  assert.equal(matchConfirmation(appt, [req()]).kind, "NONE");
});

test("match: observação sem protocolo não interfere no match por documento", () => {
  const appt = { ...APPT, slotObs: "Paciente pediu sala 2" };
  const m = matchConfirmation(appt, [req()]);
  assert.equal(m.kind, "AUTO");
  if (m.kind === "AUTO") assert.equal(m.matchedBy, "document");
});

test("match: dois candidatos no mesmo slot => AMBIGUOUS", () => {
  const r1 = req({ id: "req-a", patient_id: "wapat-1" });
  const r2 = req({ id: "req-b", patient_id: "wapat-1", patient: { ...req().patient!, id: "wapat-1" } });
  // mesmo paciente, mesmo slot — em produção o índice único impediria,
  // mas o matcher deve ser conservador
  const m = matchConfirmation(APPT, [r1, r2]);
  assert.equal(m.kind, "AMBIGUOUS");
});

// ---------- Pipeline com deps fake ----------

function makeDeps(overrides: Partial<ConfirmationDeps> = {}) {
  const events: Array<{ requestId: string; result: string; idempotencyKey: string; payload: Record<string, unknown> }> = [];
  const confirmed: string[] = [];
  const sent: Array<{ sessionId: string; jid: string; text: string; idempotencyKey: string }> = [];
  const deps: ConfirmationDeps = {
    listConfirmedAppointments: async () => [APPT],
    listPendingRequests: async () => [req()],
    listCatalogNames: async () => new Map([["spec-1", "Gastroenterologia"], ["prof-1", "Dr. Teste"]]),
    confirmRequest: async (id) => { confirmed.push(id); return true; },
    recordEvent: async (input) => { events.push(input); return { id: `ev-${events.length}` }; },
    listConfirmationEvents: async () => events.map((e, i) => ({ id: `ev-${i + 1}`, request_id: e.requestId, result: e.result, idempotency_key: e.idempotencyKey, payload: e.payload, created_at: new Date(2026, 10, 23, 12, 0, i).toISOString() })),
    findSessionForRequest: async () => "sess-1",
    sendWhatsApp: async (input) => { sent.push(input); return { duplicate: false }; },
    now: () => "2026-11-23T15:00:00Z",
    ...overrides,
  };
  return { deps, events, confirmed, sent };
}

test("pipeline: AUTO confirma, enfileira e envia uma única vez", async () => {
  const { deps, events, confirmed, sent } = makeDeps();
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 1);
  assert.equal(rec.queued, 1);
  assert.deepEqual(confirmed, ["11111111-1111-4111-8111-111111111111"]);

  const queue = await processConfirmationQueue(deps);
  assert.equal(queue.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, "sess-1");
  assert.equal(sent[0].jid, "5511999887766@s.whatsapp.net");
  assert.ok(sent[0].text.includes("está confirmado"));
  assert.ok(events.some(e => e.result === "CONFIRMATION_SENT"));
});

test("pipeline: solicitação de exame confirma como exame, não consulta", async () => {
  const examReq = req({
    specialty_id: null,
    attendance_context: { exam: true, examName: "Manometria Anoretal", flow: "exams" },
  });
  const { deps, sent } = makeDeps({ listPendingRequests: async () => [examReq] });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  await processConfirmationQueue(deps);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("está confirmado"));
  assert.ok(sent[0].text.includes("Exame: Manometria Anoretal"));
  assert.ok(!sent[0].text.includes("consulta") && !sent[0].text.includes("Especialidade:"));
});

test("pipeline: exame confirmado inclui preparo da base de conhecimento", async () => {
  const examReq = req({
    specialty_id: null,
    attendance_context: { exam: true, examName: "Manometria Anoretal", flow: "exams" },
  });
  const prep = "Para a manometria anoretal, faca jejum de 8 horas antes do exame.";
  const { deps, sent } = makeDeps({
    listPendingRequests: async () => [examReq],
    retrieveKnowledge: async () => [{
      document_id: "d1", version: 1, title: "Preparo Manometria", source: "doc",
      content: prep, similarity: 0.9,
    }],
  });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  await processConfirmationQueue(deps);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.includes("Orientações de preparo"));
  assert.ok(sent[0].text.includes(prep));
});

test("pipeline: consulta confirmada nunca inclui preparo", async () => {
  let retrieveCalled = 0;
  const { deps, sent } = makeDeps({
    retrieveKnowledge: async () => { retrieveCalled++; return []; },
  });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  await processConfirmationQueue(deps);
  assert.equal(sent.length, 1);
  assert.equal(retrieveCalled, 0);
  assert.ok(!sent[0].text.includes("preparo"));
});

test("pipeline: segunda execução não reenvia (idempotente)", async () => {
  const { deps, sent } = makeDeps();
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  await processConfirmationQueue(deps);
  // request já saiu de PENDING → novo reconcile não encontra; fila já tem SENT
  const queue2 = await processConfirmationQueue(deps);
  assert.equal(queue2.sent, 0);
  assert.equal(sent.length, 1);
});

test("pipeline: send duplicado retorna duplicate sem novo evento SENT", async () => {
  const { deps, events } = makeDeps({
    sendWhatsApp: async () => ({ duplicate: true }),
  });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  const q = await processConfirmationQueue(deps);
  assert.equal(q.sent, 1); // duplicate conta como enviado com sucesso
  assert.equal(events.filter(e => e.result === "CONFIRMATION_SENT").length, 1);
});

test("pipeline: falha de envio registra FAILED e retenta na próxima rodada", async () => {
  let calls = 0;
  const { deps, events } = makeDeps({
    sendWhatsApp: async () => { calls++; if (calls === 1) throw new Error("socket closed"); return { duplicate: false }; },
  });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  const q1 = await processConfirmationQueue(deps);
  assert.equal(q1.failed, 1);
  assert.ok(events.some(e => e.result === "CONFIRMATION_SEND_FAILED"));

  const q2 = await processConfirmationQueue(deps);
  assert.equal(q2.sent, 1);
  assert.equal(calls, 2);
});

test("pipeline: resultado incerto NUNCA é reenviado", async () => {
  let calls = 0;
  const { deps, events } = makeDeps({
    sendWhatsApp: async () => { calls++; throw new Error("SEND_RESULT_UNKNOWN: uncertain"); },
  });
  await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  await processConfirmationQueue(deps);
  await processConfirmationQueue(deps);
  await processConfirmationQueue(deps);
  assert.equal(calls, 1);
  assert.ok(events.some(e => e.result === "CONFIRMATION_SEND_UNKNOWN"));
});

test("pipeline: divergência de horário vai para revisão, sem confirmar nem enviar", async () => {
  const divergentReq = req({ slot_id: "slot-9" });
  const { deps, events, confirmed, sent } = makeDeps({
    listPendingRequests: async () => [divergentReq],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 0);
  assert.equal(rec.review, 1);
  assert.equal(confirmed.length, 0);
  const q = await processConfirmationQueue(deps);
  assert.equal(q.sent, 0);
  assert.equal(sent.length, 0);
  assert.ok(events.some(e => e.result === "CONFIRMATION_NEEDS_REVIEW" && (e.payload as { reason?: string }).reason === "slot_divergence"));
});

test("pipeline: ambiguidade vai para revisão", async () => {
  const r1 = req({ id: "req-a" });
  const r2 = req({ id: "req-b", patient_id: "wapat-2", patient: { id: "wapat-2", full_name: "B", phone_digits: "5511999887766", document: null } });
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const { deps, events, confirmed } = makeDeps({
    listConfirmedAppointments: async () => [a],
    listPendingRequests: async () => [r1, { ...r2, patient: { ...r2.patient!, document: null } }],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 0);
  assert.equal(rec.review, 1);
  assert.equal(confirmed.length, 0);
  assert.ok(events.some(e => e.result === "CONFIRMATION_NEEDS_REVIEW" && (e.payload as { reason?: string }).reason === "ambiguous_match"));
});

test("pipeline: source divergente é ignorado", async () => {
  const { deps, confirmed } = makeDeps({
    listConfirmedAppointments: async () => [{ ...APPT, source: "XCLINIC" }],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 0);
  assert.equal(confirmed.length, 0);
});

// ---------- WA-AKG P0 — identidade ambígua nunca confirma automaticamente ----------

test("pipeline: match só por telefone com paciente UNVERIFIED vai para revisão", async () => {
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const weakReq = req({
    attendance_context: { patientVerification: "pendente" },
    patient: { id: "wapat-1", full_name: "Leonardo", phone_digits: "5511999887766", document: null, identification_state: "UNVERIFIED" },
  });
  const { deps, events, confirmed, sent } = makeDeps({
    listConfirmedAppointments: async () => [a],
    listPendingRequests: async () => [weakReq],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 0);
  assert.equal(rec.review, 1);
  assert.equal(confirmed.length, 0);
  const q = await processConfirmationQueue(deps);
  assert.equal(q.sent, 0);
  assert.equal(sent.length, 0);
  assert.ok(events.some(e => e.result === "CONFIRMATION_NEEDS_REVIEW" && (e.payload as { reason?: string }).reason === "unverified_identity"));
});

test("pipeline: telefone + verificação confirmada no fluxo mantém AUTO", async () => {
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const verifiedReq = req({
    attendance_context: { patientVerification: "confirmado" },
    patient: { id: "wapat-1", full_name: "Paciente", phone_digits: "5511999887766", document: null, identification_state: "UNVERIFIED" },
  });
  const { deps, confirmed } = makeDeps({
    listConfirmedAppointments: async () => [a],
    listPendingRequests: async () => [verifiedReq],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 1);
  assert.deepEqual(confirmed, [verifiedReq.id]);
});

test("pipeline: telefone + paciente CANDIDATE vai para revisão (dado só informado)", async () => {
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const candReq = req({
    patient: { id: "wapat-1", full_name: "Paciente", phone_digits: "5511999887766", document: null, identification_state: "CANDIDATE" },
  });
  const { deps, events, confirmed, sent } = makeDeps({
    listConfirmedAppointments: async () => [a],
    listPendingRequests: async () => [candReq],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 0);
  assert.equal(rec.review, 1);
  assert.equal(confirmed.length, 0);
  const q = await processConfirmationQueue(deps);
  assert.equal(q.sent, 0);
  assert.equal(sent.length, 0);
  assert.ok(events.some(e => e.result === "CONFIRMATION_NEEDS_REVIEW" && (e.payload as { reason?: string }).reason === "unverified_identity"));
});

test("pipeline: telefone + paciente CONFIRMED na base mantém AUTO", async () => {
  const a = { ...APPT, patient: { ...APPT.patient!, document: null } };
  const confReq = req({
    patient: { id: "wapat-1", full_name: "Paciente", phone_digits: "5511999887766", document: null, identification_state: "CONFIRMED" },
  });
  const { deps, confirmed } = makeDeps({
    listConfirmedAppointments: async () => [a],
    listPendingRequests: async () => [confReq],
  });
  const rec = await reconcileOfficialConfirmations(deps, "XCLINIC_DEMO");
  assert.equal(rec.confirmed, 1);
  assert.deepEqual(confirmed, [confReq.id]);
});
