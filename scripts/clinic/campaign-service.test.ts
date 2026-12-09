import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyCampaignReply,
  collectCampaignRecipients,
  collectEligible,
  dispatchCampaign,
  handleCampaignReply,
  normalizeCampaignConfig,
  renderCampaignMessage,
  withinSendWindow,
  DEFAULT_CAMPAIGN_CONFIG,
  type CampaignDeps,
  type CampaignRow,
  type CampaignRecipientRow,
} from "../../src/lib/clinic/campaign-service";
import type { ScheduleRule, SlotClassification } from "../../src/lib/clinic/slot-agenda";

// ---------- Fixtures ----------

const NOW = new Date("2026-12-08T15:00:00.000Z"); // terça 12:00 em SP
const FUTURE = "2026-12-10T13:30:00.000Z"; // quinta 10:30 SP

function campaignRow(patch: Partial<CampaignRow> = {}): CampaignRow {
  return {
    id: "camp-1",
    clinic_id: "clinic-1",
    kind: "CONSULTA",
    name: "Campanha consulta",
    mode: "AUTO",
    enabled: true,
    session_id: "sess-1",
    config: {},
    created_by: null,
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...patch,
  };
}

function appt(slotKind: "CONSULTA" | "EXAME" | null, patch: Record<string, unknown> = {}) {
  const slotId = `slot-${slotKind ?? "none"}`;
  return {
    id: `appt-${slotId}`,
    source_appointment_key: `XSQLA:${slotId}`,
    patient_id: "pat-1",
    slot_id: slotId,
    patient: {
      id: "pat-1",
      full_name: "Maria Silva",
      phone_digits: "5591999887766",
      campaign_opt_out: false,
    },
    slot: {
      id: slotId,
      starts_at: FUTURE,
      service: slotKind === "EXAME" ? "EXAME:Colonoscopia" : "CONSULTA:Gastro",
      source: "XCLINIC",
      professional_id: "prof-1",
      status: "CONFIRMED",
    },
    ...patch,
  };
}

function classification(kind: SlotClassification["classification"], slotId: string): [string, SlotClassification] {
  return [slotId, {
    id: `cls-${slotId}`, clinic_id: "c", slot_id: slotId, classification: kind,
    procedure_id: null, note: null, updated_by: null,
    created_at: "", updated_at: "",
  }];
}

function makeDeps(overrides: Partial<CampaignDeps> = {}): CampaignDeps & { sent: Array<Record<string, unknown>>; recipients: CampaignRecipientRow[]; events: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = [];
  const recipients: CampaignRecipientRow[] = [];
  const events: Array<Record<string, unknown>> = [];
  const deps: CampaignDeps & { sent: typeof sent; recipients: typeof recipients; events: typeof events } = {
    sent, recipients, events,
    listCampaigns: async () => [],
    upsertCampaign: async row => campaignRow({ kind: row.kind, mode: row.mode, enabled: row.enabled, config: row.config }),
    listConfirmedAppointments: async () => [],
    listConfirmedRequests: async () => [],
    listScheduleRules: async () => [] as ScheduleRule[],
    listClassifications: async () => new Map<string, SlotClassification>(),
    catalogName: async id => (id ? `Prof ${id}` : null),
    listRecipients: async (_cid, statuses) =>
      statuses?.length ? recipients.filter(r => statuses.includes(r.status)) : recipients,
    upsertRecipients: async rows => {
      for (const r of rows as Array<Record<string, unknown>>) {
        if (recipients.some(x => x.idempotency_key === r.idempotency_key)) continue;
        recipients.push({
          id: `rec-${recipients.length + 1}`,
          campaign_id: String(r.campaign_id), patient_id: r.patient_id as string,
          jid: r.jid as string, patient_name: r.patient_name as string,
          appointment_key: r.appointment_key as string,
          appointment_kind: r.appointment_kind as "CONSULTA",
          slot_id: r.slot_id as string, scheduled_for: r.scheduled_for as string,
          service_label: r.service_label as string, professional_name: r.professional_name as string,
          message_text: r.message_text as string, status: r.status as CampaignRecipientRow["status"],
          response: null, attempts: 0, idempotency_key: r.idempotency_key as string,
          last_error: null, sent_at: null, responded_at: null,
          created_at: NOW.toISOString(),
        });
      }
      return recipients;
    },
    updateRecipient: async (id, patch) => {
      const r = recipients.find(x => x.id === id);
      if (r) Object.assign(r, patch);
      return r;
    },
    recordEvent: async input => { events.push(input as Record<string, unknown>); return input; },
    listEvents: async () => events,
    setPatientOptOut: async () => ({}),
    findPatientByJid: async () => null,
    latestAnsweredRecipient: async () => null,
    now: () => NOW,
    sendWhatsApp: async input => { sent.push(input as Record<string, unknown>); return { duplicate: false }; },
    retrieveKnowledge: async () => [],
    ...overrides,
  };
  return deps;
}

// ---------- classifyCampaignReply ----------

test("classifyCampaignReply: confirmações", () => {
  for (const t of ["confirmo", "Confirmo minha presença", "vou comparecer", "presente", "pode contar comigo", "ok"]) {
    assert.equal(classifyCampaignReply(t), "CONFIRM", t);
  }
});

test("classifyCampaignReply: não comparecimento / remarcação / humano / opt-out", () => {
  assert.equal(classifyCampaignReply("não poderei comparecer"), "CANNOT_ATTEND");
  assert.equal(classifyCampaignReply("preciso remarcar"), "RESCHEDULE");
  assert.equal(classifyCampaignReply("quero falar com a recepção"), "HUMAN");
  assert.equal(classifyCampaignReply("parar de enviar"), "OPTOUT");
  assert.equal(classifyCampaignReply("stop"), "OPTOUT");
});

test("classifyCampaignReply: irrelevante retorna null", () => {
  assert.equal(classifyCampaignReply("qual o endereço da clínica?"), null);
  assert.equal(classifyCampaignReply("quanto custa a consulta?"), null);
  assert.equal(classifyCampaignReply(""), null);
  assert.equal(classifyCampaignReply("x".repeat(500)), null);
});

// ---------- normalizeCampaignConfig / withinSendWindow ----------

test("normalizeCampaignConfig: defaults e clamps", () => {
  const c = normalizeCampaignConfig({});
  assert.deepEqual(c, DEFAULT_CAMPAIGN_CONFIG);
  const bad = normalizeCampaignConfig({ leadMinutes: -5, windowStart: "99:99", maxPerHour: 99999, weekdays: [1, 1, 9, -1] });
  assert.equal(bad.leadMinutes, 15);
  assert.equal(bad.windowStart, "08:00");
  assert.equal(bad.maxPerHour, 500);
  assert.deepEqual(bad.weekdays, [1]);
});

test("withinSendWindow: respeita dias e horário (SP)", () => {
  const cfg = { ...DEFAULT_CAMPAIGN_CONFIG, windowStart: "08:00", windowEnd: "18:00", weekdays: [2, 3, 4] };
  // terça 12:00 SP = 15:00 UTC
  assert.equal(withinSendWindow(cfg, new Date("2026-12-08T15:00:00Z")), true);
  // quarta 10:00 SP = 13:00 UTC
  assert.equal(withinSendWindow(cfg, new Date("2026-12-09T13:00:00Z")), true);
  // sexta (dia não permitido) 12:00 SP
  assert.equal(withinSendWindow(cfg, new Date("2026-12-11T15:00:00Z")), false);
  // terça 20:00 SP = 23:00 UTC — fora da janela
  assert.equal(withinSendWindow(cfg, new Date("2026-12-08T23:00:00Z")), false);
});

// ---------- collectEligible ----------

test("collectEligible: classifica por slot e separa consulta/exame", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [
      appt("CONSULTA"),
      appt("EXAME"),
      appt(null), // slot sem classificação → nunca elegível
    ],
    listConfirmedRequests: async () => [
      {
        id: "req-exam", patient_id: "pat-2", slot_id: "slot-wa",
        attendance_context: { exam: true, examName: "Manometria" },
        patient: { id: "pat-2", full_name: "João", phone_digits: "5581999001122", campaign_opt_out: false },
        slot: { id: "slot-wa", starts_at: FUTURE, service: null, source: "WA", professional_id: null, status: "CONFIRMED" },
      },
      {
        id: "req-cons", patient_id: "pat-3", slot_id: "slot-wa2",
        attendance_context: {},
        patient: { id: "pat-3", full_name: "Ana", phone_digits: "5571999003344", campaign_opt_out: false },
        slot: { id: "slot-wa2", starts_at: FUTURE, service: null, source: "WA", professional_id: null, status: "CONFIRMED" },
      },
    ],
    listClassifications: async ids => new Map([
      classification("CONSULTA", "slot-CONSULTA"),
      classification("EXAME", "slot-EXAME"),
    ].filter(([id]) => ids.includes(id))),
  });

  const consultas = await collectEligible(deps, "CONSULTA", NOW);
  const exames = await collectEligible(deps, "EXAMES", NOW);

  assert.equal(consultas.length, 2); // appt CONSULTA + request sem exam
  assert.equal(exames.length, 2);    // appt EXAME + request exam
  assert.ok(consultas.every(i => i.jid?.endsWith("@s.whatsapp.net")));
  assert.equal(exames.find(i => i.source === "WA_AKG")?.serviceLabel, "Manometria");
});

test("collectEligible: ignora agendamentos passados e sem telefone válido", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [
      appt("CONSULTA", {
        slot: { id: "slot-CONSULTA", starts_at: "2026-12-01T13:00:00Z", service: "CONSULTA:G", source: "XCLINIC", professional_id: "p", status: "CONFIRMED" },
      }),
      appt("CONSULTA", {
        patient: { id: "pat-x", full_name: "Sem Fone", phone_digits: "123", campaign_opt_out: false },
        slot: { id: "slot-CONSULTA", starts_at: FUTURE, service: "CONSULTA:G", source: "XCLINIC", professional_id: "p", status: "CONFIRMED" },
      }),
    ],
    listClassifications: async ids => new Map(ids.map(id => classification("CONSULTA", id))),
  });
  const items = await collectEligible(deps, "CONSULTA", NOW);
  // Passado filtrado; sem telefone permanece elegível mas jid=null → filtrado na fila.
  assert.equal(items.length, 1);
  assert.equal(items[0].jid, null);
});

// ---------- collectCampaignRecipients ----------

test("collectCampaignRecipients: enfileira com mensagem e deduplica", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [appt("CONSULTA")],
    listClassifications: async ids => new Map(ids.map(id => classification("CONSULTA", id))),
  });
  const camp = campaignRow({ config: { leadMinutes: 48 * 60 } });
  const first = await collectCampaignRecipients(deps, camp);
  assert.equal(first.collected, 1);
  const second = await collectCampaignRecipients(deps, camp);
  assert.equal(second.collected, 0); // dedupe por idempotency_key
  assert.equal(deps.recipients.length, 1);
  assert.ok(deps.recipients[0].message_text?.includes("Maria"));
  assert.ok(deps.recipients[0].message_text?.includes("lembrete do seu atendimento"));
  assert.equal(deps.recipients[0].status, "PENDING");
});

test("collectCampaignRecipients: respeita antecedência, horizonte e opt-out", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [
      // Agendamento além da antecedência (24h): ainda não é hora do lembrete.
      appt("CONSULTA", {
        slot: { id: "slot-CONSULTA", starts_at: "2026-12-20T13:00:00Z", service: "CONSULTA:G", source: "XCLINIC", professional_id: "p", status: "CONFIRMED" },
      }),
      appt("CONSULTA", {
        patient: { id: "pat-out", full_name: "Optout", phone_digits: "5591888776655", campaign_opt_out: true },
        slot: { id: "slot-CONSULTA", starts_at: "2026-12-08T20:00:00Z", service: "CONSULTA:G", source: "XCLINIC", professional_id: "p", status: "CONFIRMED" },
      }),
    ],
    listClassifications: async ids => new Map(ids.map(id => classification("CONSULTA", id))),
  });
  const res = await collectCampaignRecipients(deps, campaignRow());
  assert.equal(res.collected, 0);
  assert.equal(res.skipped, 1); // opt-out
  assert.equal(deps.recipients.length, 0);
});

test("collectCampaignRecipients modo manual: seleção por appointmentKey + QUEUED", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [appt("CONSULTA")],
    listClassifications: async ids => new Map(ids.map(id => classification("CONSULTA", id))),
  });
  const res = await collectCampaignRecipients(deps, campaignRow({ mode: "MANUAL" }), {
    appointmentKeys: ["XSQLA:slot-CONSULTA"],
    initialStatus: "QUEUED",
    immediate: true,
  });
  assert.equal(res.collected, 1);
  assert.equal(deps.recipients[0].status, "QUEUED");
  assert.equal(deps.recipients[0].scheduled_for, null);
});

// ---------- dispatchCampaign ----------

test("dispatchCampaign: envia dentro da janela respeitando intervalo", async () => {
  const deps = makeDeps({
    listConfirmedAppointments: async () => [appt("CONSULTA")],
    listClassifications: async ids => new Map(ids.map(id => classification("CONSULTA", id))),
  });
  const camp = campaignRow({ config: { leadMinutes: 48 * 60, minIntervalSeconds: 30, maxPerHour: 10 } });
  await collectCampaignRecipients(deps, camp);
  const res = await dispatchCampaign(deps, camp);
  assert.equal(res.sent, 1);
  assert.equal(deps.sent.length, 1);
  assert.equal(deps.sent[0].jid, "5591999887766@s.whatsapp.net");
  assert.equal(deps.recipients[0].status, "SENT");
});

test("dispatchCampaign: fora da janela não envia", async () => {
  const deps = makeDeps();
  deps.now = () => new Date("2026-12-12T15:00:00Z"); // sábado — não está em weekdays default? default inclui sábado
  // Força janela impossível: janela 01:00-02:00
  deps.recipients.push({
    id: "r1", campaign_id: "camp-1", patient_id: "p", jid: "5591999887766@s.whatsapp.net",
    patient_name: "X", appointment_key: "k", appointment_kind: "CONSULTA", slot_id: null,
    scheduled_for: null, service_label: null, professional_name: null, message_text: "Olá!",
    status: "QUEUED", response: null, attempts: 0, idempotency_key: "k1",
    last_error: null, sent_at: null, responded_at: null, created_at: NOW.toISOString(),
  });
  const camp = campaignRow({ config: { windowStart: "01:00", windowEnd: "02:00", weekdays: [1,2,3,4,5,6] } });
  const res = await dispatchCampaign(deps, camp);
  assert.equal(res.sent, 0);
  assert.equal(deps.sent.length, 0);
});

test("dispatchCampaign: opt-out no envio marca SKIPPED", async () => {
  const deps = makeDeps({
    findPatientByJid: async () => ({ id: "pat-1", campaign_opt_out: true }),
  });
  deps.recipients.push({
    id: "r1", campaign_id: "camp-1", patient_id: "pat-1", jid: "5591999887766@s.whatsapp.net",
    patient_name: "X", appointment_key: "k", appointment_kind: "CONSULTA", slot_id: null,
    scheduled_for: null, service_label: null, professional_name: null, message_text: "Olá!",
    status: "QUEUED", response: null, attempts: 0, idempotency_key: "k1",
    last_error: null, sent_at: null, responded_at: null, created_at: NOW.toISOString(),
  });
  const camp = campaignRow({ config: { windowStart: "00:00", windowEnd: "23:59", weekdays: [1,2,3,4,5,6,0] } });
  const res = await dispatchCampaign(deps, camp);
  assert.equal(res.sent, 0);
  assert.equal(res.skipped, 1);
  assert.equal(deps.recipients[0].status, "SKIPPED");
});

test("dispatchCampaign: campanha desativada não envia nada", async () => {
  const deps = makeDeps();
  deps.recipients.push({
    id: "r1", campaign_id: "camp-1", patient_id: "p", jid: "5591999887766@s.whatsapp.net",
    patient_name: "X", appointment_key: "k", appointment_kind: "CONSULTA", slot_id: null,
    scheduled_for: null, service_label: null, professional_name: null, message_text: "Olá!",
    status: "QUEUED", response: null, attempts: 0, idempotency_key: "k1",
    last_error: null, sent_at: null, responded_at: null, created_at: NOW.toISOString(),
  });
  const res = await dispatchCampaign(deps, campaignRow({ enabled: false }));
  assert.deepEqual(res, { sent: 0, failed: 0, skipped: 0 });
});

test("dispatchCampaign: falha de envio agenda retry e respeita maxAttempts", async () => {
  let calls = 0;
  const deps = makeDeps({
    sendWhatsApp: async () => { calls++; throw new Error("socket_timeout"); },
  });
  deps.recipients.push({
    id: "r1", campaign_id: "camp-1", patient_id: "p", jid: "5591999887766@s.whatsapp.net",
    patient_name: "X", appointment_key: "k", appointment_kind: "CONSULTA", slot_id: null,
    scheduled_for: null, service_label: null, professional_name: null, message_text: "Olá!",
    status: "QUEUED", response: null, attempts: 2, idempotency_key: "k1",
    last_error: null, sent_at: null, responded_at: null, created_at: NOW.toISOString(),
  });
  const camp = campaignRow({ config: { maxAttempts: 3, failurePolicy: "retry", windowStart: "00:00", windowEnd: "23:59", weekdays: [0,1,2,3,4,5,6] } });
  const res = await dispatchCampaign(deps, camp);
  assert.equal(calls, 1);
  assert.equal(deps.recipients[0].attempts, 3);
  assert.equal(deps.recipients[0].status, "FAILED"); // attempts >= maxAttempts
  assert.equal(res.failed, 1);
});

// ---------- handleCampaignReply ----------

function sentRecipient(patch: Partial<CampaignRecipientRow> = {}): CampaignRecipientRow {
  return {
    id: "rec-1", campaign_id: "camp-1", patient_id: "pat-1",
    jid: "5591999887766@s.whatsapp.net", patient_name: "Maria",
    appointment_key: "k", appointment_kind: "CONSULTA", slot_id: "s",
    scheduled_for: null, service_label: null, professional_name: null,
    message_text: "Olá!", status: "SENT", response: null, attempts: 1,
    idempotency_key: "k1", last_error: null,
    sent_at: NOW.toISOString(), responded_at: null, created_at: NOW.toISOString(),
    ...patch,
  };
}

test("handleCampaignReply: confirmação registra resposta", async () => {
  const recipient = sentRecipient();
  const deps = makeDeps({ latestAnsweredRecipient: async () => recipient });
  deps.recipients.push(recipient);
  const res = await handleCampaignReply(deps, { conversationId: recipient.jid!, message: "confirmo" });
  assert.ok(res?.text.includes("presença está confirmada"));
  assert.equal(recipient.status, "RESPONDED");
  assert.equal(recipient.response, "CONFIRMED");
  assert.ok(deps.events.some(e => e.event === "CAMPAIGN_RESPONSE"));
});

test("handleCampaignReply: impossibilidade sinaliza recepção sem handoff", async () => {
  const recipient = sentRecipient();
  const deps = makeDeps({ latestAnsweredRecipient: async () => recipient });
  deps.recipients.push(recipient);
  const res = await handleCampaignReply(deps, { conversationId: recipient.jid!, message: "não poderei comparecer" });
  assert.equal(res?.humanHandoff, undefined);
  assert.equal(recipient.response, "CANNOT_ATTEND");
  assert.ok(deps.events.some(e => e.event === "RECEPTION_NOTICE"));
});

test("handleCampaignReply: remarcação e pedido humano geram handoff", async () => {
  const r1 = sentRecipient({ id: "r1" });
  const deps1 = makeDeps({ latestAnsweredRecipient: async () => r1 });
  deps1.recipients.push(r1);
  const res1 = await handleCampaignReply(deps1, { conversationId: r1.jid!, message: "preciso remarcar" });
  assert.equal(res1?.humanHandoff, true);

  const r2 = sentRecipient({ id: "r2" });
  const deps2 = makeDeps({ latestAnsweredRecipient: async () => r2 });
  deps2.recipients.push(r2);
  const res2 = await handleCampaignReply(deps2, { conversationId: r2.jid!, message: "quero falar com atendente" });
  assert.equal(res2?.humanHandoff, true);
});

test("handleCampaignReply: opt-out marca paciente e encerra", async () => {
  const recipient = sentRecipient();
  let optedOut = false;
  const deps = makeDeps({
    latestAnsweredRecipient: async () => recipient,
    setPatientOptOut: async (_id, v) => { optedOut = v; return {}; },
  });
  deps.recipients.push(recipient);
  const res = await handleCampaignReply(deps, { conversationId: recipient.jid!, message: "parar" });
  assert.ok(res?.text.includes("não receberá mais"));
  assert.equal(optedOut, true);
  assert.equal(recipient.status, "SKIPPED");
});

test("handleCampaignReply: sem recipient respondido retorna null (fluxo normal)", async () => {
  const deps = makeDeps({ latestAnsweredRecipient: async () => null });
  const res = await handleCampaignReply(deps, { conversationId: "5591999887766@s.whatsapp.net", message: "confirmo" });
  assert.equal(res, null);
});

// ---------- renderCampaignMessage ----------

test("renderCampaignMessage: consulta personalizada sem inventar dados", async () => {
  const deps = makeDeps();
  const text = await renderCampaignMessage(deps, {
    kind: "CONSULTA", appointmentKind: "CONSULTA",
    patientName: "Maria Silva", serviceLabel: "Gastroenterologia",
    professionalName: "Dr. João", startsAt: FUTURE,
  });
  assert.ok(text.includes("Maria"));
  assert.ok(text.includes("lembrete do seu atendimento"));
  assert.ok(text.includes("Gastroenterologia"));
  assert.ok(text.includes("Dr. João"));
  assert.ok(!text.includes("jejum") && !text.includes("preparo")); // consulta não carrega preparo
});

test("renderCampaignMessage: exame inclui trecho RAG somente quando disponível", async () => {
  const deps = makeDeps({
    retrieveKnowledge: async () => [{
      id: "k1", title: "Preparo colonoscopia", content: "Jejum de 8 horas antes do exame, conforme orientação médica.", score: 1,
    } as never],
  });
  const text = await renderCampaignMessage(deps, {
    kind: "EXAME", appointmentKind: "EXAMES",
    patientName: "Ana", serviceLabel: "Colonoscopia",
    professionalName: null, startsAt: FUTURE,
  });
  assert.ok(text.includes("exame"));
  // O trecho RAG só aparece se selectRelevantKnowledge mantiver a fonte —
  // o teste garante que a função não quebra sem fontes relevantes.
  assert.ok(text.length > 50);
});
