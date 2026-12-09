import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMenuOption, type ClinicAttendOps, type MenuOption } from "../../src/lib/clinic/menu-router";
import { handleConsultationMessage, type ConsultationAgendaDeps, type ConsultationContext } from "../../src/lib/clinic/consultation-flow";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";
import type { ExamAgendaOps } from "../../src/lib/clinic/exam-agenda";
import { updateCatalogItemAdmin, deleteCatalogItem } from "../../src/lib/clinic/slot-agenda";
import { StoreError } from "../../src/lib/supabase/store";

// ============================================================
// Matriz de modalidades — regra exame ∩ médico e modalidade
// individual do médico em consultas. Sem rede/Supabase: ops de
// exame e deps de consulta são fakes; o catálogo admin usa fetch
// mockado.
// ============================================================

const examsOption: MenuOption = { id: "exams", name: "Exames", via: "text" };
const emptyQuery = <T,>(_payload: Record<string, unknown>): Promise<T> => Promise.resolve({} as T);

const EXAM = { id: "p-colon", name: "Colonoscopia" };
const PROF = { id: "prof-1", name: "Dr. Alfa" };
const SLOT = { id: "slot-1", startsAt: "2027-01-05T13:00:00.000Z", professionalName: "Dr. Alfa", professionalId: PROF.id };

function examOps(opts: {
  examModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null;
  profModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null;
  examId?: string;
  profId?: string;
}): ExamAgendaOps {
  return {
    listCatalog: async () => [{
      ...EXAM,
      id: opts.examId ?? EXAM.id,
      ...(opts.examModality !== undefined ? { modalidade: opts.examModality } : {}),
    }],
    listSlots: async () => [SLOT],
    listProfessionals: async () => [{
      ...PROF,
      id: opts.profId ?? PROF.id,
      ...(opts.profModality !== undefined ? { modalidade: opts.profModality } : {}),
    }],
  };
}

const attendWith = (ops: ExamAgendaOps): ClinicAttendOps => ({ exams: ops });
const TRIGGER = "quero colonoscopia com dr alfa";

async function startExam(examModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null, profModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null) {
  return handleMenuOption(examsOption, [], null, emptyQuery, attendWith(examOps({ examModality, profModality })), TRIGGER);
}

// ---------- Exames: interseção exame ∩ médico ----------

test("exame PARTICULAR + médico AMBAS → agenda particular direto", async () => {
  const r = await startExam("PARTICULAR", "AMBAS");
  assert.equal(r.newState.data.modality, "particular");
  assert.equal(r.newState.data.awaitingModality, undefined);
  assert.match(r.response, /horários/i);
  assert.doesNotMatch(r.response, /guia médica/i);
  assert.equal(r.humanHandoff, undefined);
});

test("exame CONVENIO + médico AMBAS → agenda + guia obrigatória", async () => {
  const r = await startExam("CONVENIO", "AMBAS");
  assert.match(r.response, /guia médica/i);
  assert.equal(r.newState.data.modality, "convenio");
  assert.equal(r.newState.data.examGuideStatus, "awaiting");
  assert.equal(r.humanHandoff, undefined);
});

test("exame AMBAS + médico PARTICULAR → somente particular", async () => {
  const r = await startExam("AMBAS", "PARTICULAR");
  assert.equal(r.newState.data.modality, "particular");
  assert.match(r.response, /somente como particular/i);
  assert.doesNotMatch(r.response, /guia médica/i);
});

test("exame CONVENIO + médico PARTICULAR → interseção vazia → handoff", async () => {
  const r = await startExam("CONVENIO", "PARTICULAR");
  assert.equal(r.humanHandoff, true);
  assert.match(r.response, /modalidade de atendimento compatível/i);
});

test("exame AMBAS + médico AMBAS → pergunta convênio/particular", async () => {
  const r = await startExam("AMBAS", "AMBAS");
  assert.match(r.response, /convênio ou particular/i);
  assert.equal(r.newState.data.awaitingModality, true);
  assert.equal(r.newState.data.examProcedureId, EXAM.id);
});

test("exame sem modalidade configurada → handoff", async () => {
  const r = await startExam(null, "AMBAS");
  assert.equal(r.humanHandoff, true);
  assert.match(r.response, /configuração de modalidades/i);
});

test("médico sem modalidade configurada → handoff", async () => {
  const r = await startExam("AMBAS", null);
  assert.equal(r.humanHandoff, true);
  assert.match(r.response, /configuração de modalidades/i);
});

test("exame PARTICULAR sem médico informado → particular direto", async () => {
  const r = await handleMenuOption(
    examsOption, [], null, emptyQuery,
    attendWith(examOps({ examModality: "PARTICULAR", profModality: "AMBAS" })),
    "quero colonoscopia",
  );
  assert.equal(r.newState.data.modality, "particular");
  assert.match(r.response, /horários/i);
});

// ---------- Consultas: modalidade individual do médico ----------

const CTX: ConsultationContext = { ownerId: "o1", conversationId: "c1", requestId: "r1", phone: "5511999990000" };
const SPEC = { id: "spec-1", name: "Proctologia" };
const CSLOT = { id: "cslot-1", startsAt: "2027-01-06T13:00:00.000Z", professionalName: "Dr. Alfa", professionalId: PROF.id };

function makeDeps(professionals: Array<{ id: string; name: string; modality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null }>): ConsultationAgendaDeps {
  return {
    listSpecialties: async () => [SPEC],
    listProfessionals: async () => professionals,
    listSlots: async () => [CSLOT],
    findPatientsByPhone: async () => [],
    upsertPatient: async () => ({ id: "pat-1" }),
    requestAppointment: async () => ({ id: "req-1", status: "PENDING", idempotent: false }),
    recordResult: async () => ({}),
  };
}

function step7State(modality: "particular" | "convenio", profModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null, withProfessionalOptions = true) {
  return {
    activeFlow: "consultations",
    step: 7,
    data: {
      specialtyId: SPEC.id, specialty: SPEC.name,
      professionalId: PROF.id, professionalName: PROF.name,
      modality, consultationType: "primeira",
      ...(withProfessionalOptions ? { professionalOptions: [{ id: PROF.id, name: PROF.name, modality: profModality ?? null }] } : {}),
      slotId: "old-slot", slotLabel: "x", patientId: "pat-1", patientName: "Maria",
    },
  } as ConversationFlowState;
}

async function changeSlot(modality: "particular" | "convenio", profModality?: "CONVENIO" | "PARTICULAR" | "AMBAS" | null) {
  const deps = makeDeps([{ id: PROF.id, name: PROF.name, modality: profModality ?? null }]);
  return handleConsultationMessage(step7State(modality, profModality), "quero mudar o horário", CTX, deps);
}

test("consulta particular + médico CONVENIO → handoff", async () => {
  const r = await changeSlot("particular", "CONVENIO");
  assert.equal(r.humanHandoff, true);
  assert.match(r.response, /configuração de modalidades/i);
});

test("consulta particular + médico PARTICULAR → horários", async () => {
  const r = await changeSlot("particular", "PARTICULAR");
  assert.match(r.response, /Horários disponíveis/);
  assert.equal(r.humanHandoff, undefined);
});

test("consulta particular + médico AMBAS → horários", async () => {
  const r = await changeSlot("particular", "AMBAS");
  assert.match(r.response, /Horários disponíveis/);
});

test("consulta particular + médico sem modalidade → handoff", async () => {
  const r = await changeSlot("particular", null);
  assert.equal(r.humanHandoff, true);
});

test("consulta convênio + médico CONVENIO → horários", async () => {
  const r = await changeSlot("convenio", "CONVENIO");
  assert.match(r.response, /Horários disponíveis/);
  assert.equal(r.humanHandoff, undefined);
});

test("consulta convênio + médico PARTICULAR → handoff", async () => {
  const r = await changeSlot("convenio", "PARTICULAR");
  assert.equal(r.humanHandoff, true);
});

test("consulta 'qualquer médico': slots de profissional sem configuração nunca são ofertados", async () => {
  const deps = makeDeps([
    { id: PROF.id, name: PROF.name, modality: "PARTICULAR" },
    { id: "prof-2", name: "Dr. Beta", modality: null },
  ]);
  deps.listSlots = async () => [
    CSLOT,
    { id: "cslot-2", startsAt: "2027-01-07T13:00:00.000Z", professionalName: "Dr. Beta", professionalId: "prof-2" },
  ];
  const s = {
    activeFlow: "consultations",
    step: 7,
    data: {
      specialtyId: SPEC.id, specialty: SPEC.name,
      professionalName: "Primeiro horário disponível",
      modality: "particular", consultationType: "primeira",
      professionalOptions: [
        { id: PROF.id, name: PROF.name, modality: "PARTICULAR" },
        { id: "prof-2", name: "Dr. Beta", modality: null },
      ],
      slotId: "old-slot", slotLabel: "x", patientId: "pat-1", patientName: "Maria",
    },
  } as ConversationFlowState;
  const r = await handleConsultationMessage(s, "quero mudar o horário", CTX, deps);
  assert.match(r.response, /Horários disponíveis/);
  const view = r.newState.data.slotView ?? [];
  assert.ok(view.includes("cslot-1"));
  assert.ok(!view.includes("cslot-2"));
});

// ---------- Catálogo admin: merge JSONB, validação, exclusão ----------

type RecordedCall = {
  url: string;
  method: string;
  body: { attributes?: Record<string, unknown>; active?: boolean; kind?: string; clinic_id?: string } | null;
  headers: Headers;
};

function mockFetchSequence(responses: Array<{ status?: number; body: unknown }>) {
  const calls: RecordedCall[] = [];
  let i = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      headers: new Headers(init?.headers),
    });
    const r = responses[Math.min(i++, responses.length - 1)];
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

const ITEM = {
  id: "item-1", kind: "PROCEDURE", name: "Colonoscopia", source: "WA_AKG",
  active: true, attributes: { tipo: "EXAME", fixtureOnly: false, createdBy: "user-1" },
};

test("admin: PATCH de modalidade faz merge e preserva attributes existentes", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  const { calls, restore } = mockFetchSequence([
    { body: [ITEM] },
    { body: [{ id: "item-1", kind: "PROCEDURE", name: "Colonoscopia" }] },
  ]);
  try {
    await updateCatalogItemAdmin({ id: "item-1", modality: "AMBAS", synonyms: ["colonoscopia", "colo"], actorId: "admin-1" });
    const attrs = calls[1].body!.attributes!;
    assert.equal(attrs.modalidade, "AMBAS");
    assert.deepEqual(attrs.synonyms, ["colonoscopia", "colo"]);
    // Chaves pré-existentes preservadas — nunca substitui o JSONB inteiro.
    assert.equal(attrs.tipo, "EXAME");
    assert.equal(attrs.fixtureOnly, false);
    assert.equal(attrs.createdBy, "user-1");
  } finally { restore(); }
});

test("admin: modalidade inválida é rejeitada; null remove a chave", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  const { restore } = mockFetchSequence([{ body: [ITEM] }]);
  try {
    await assert.rejects(
      updateCatalogItemAdmin({ id: "item-1", modality: "GRATIS", actorId: "a" }),
      (e: unknown) => e instanceof StoreError && e.status === 400,
    );
    // modality null → chave removida do merge.
    const m2 = mockFetchSequence([
      { body: [{ ...ITEM, attributes: { ...ITEM.attributes, modalidade: "PARTICULAR" } }] },
      { body: [{ id: "item-1" }] },
    ]);
    try {
      await updateCatalogItemAdmin({ id: "item-1", modality: null, actorId: "a" });
      assert.equal(m2.calls[1].body!.attributes!.modalidade, undefined);
      assert.equal(m2.calls[1].body!.attributes!.tipo, "EXAME");
    } finally { m2.restore(); }
  } finally { restore(); }
});

test("admin: nome de PROFESSIONAL não pode ser alterado", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  const { restore } = mockFetchSequence([{
    body: [{ ...ITEM, kind: "PROFESSIONAL", source: "XCLINIC", source_id: "MED:3", name: "Dr. Daniel" }],
  }]);
  try {
    await assert.rejects(
      updateCatalogItemAdmin({ id: "item-1", name: "Outro Nome", actorId: "a" }),
      (e: unknown) => e instanceof StoreError && e.status === 400,
    );
    // Mas modalidade individual do médico é permitida.
    const m2 = mockFetchSequence([
      { body: [{ ...ITEM, kind: "PROFESSIONAL", source: "XCLINIC", source_id: "MED:3" }] },
      { body: [{ id: "item-1" }] },
    ]);
    try {
      await updateCatalogItemAdmin({ id: "item-1", modality: "CONVENIO", actorId: "a" });
      assert.equal(m2.calls[1].body!.attributes!.modalidade, "CONVENIO");
    } finally { m2.restore(); }
  } finally { restore(); }
});

test("admin: exclusão WA_AKG apaga; XCLINIC recebe supressão lógica", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  // WA_AKG sem dependências → DELETE físico.
  const wa = mockFetchSequence([
    { body: [ITEM] },
    { body: [] }, { body: [] }, { body: [] }, { body: [] }, { body: [] }, // 5 checagens de dependência vazias
    { body: [{ id: "item-1" }] },
  ]);
  try {
    const r = await deleteCatalogItem("item-1");
    assert.deepEqual(r, { deleted: true, suppressed: false });
    assert.equal(wa.calls.at(-1)!.method, "DELETE");
  } finally { wa.restore(); }

  // XCLINIC → PATCH active=false + adminSuppressed (nunca DELETE).
  const xc = mockFetchSequence([
    { body: [{ ...ITEM, source: "XCLINIC", source_id: "PROC:9" }] },
    { body: [] }, { body: [] }, { body: [] }, { body: [] }, { body: [] },
    { body: [{ id: "item-1" }] },
  ]);
  try {
    const r = await deleteCatalogItem("item-1");
    assert.deepEqual(r, { deleted: false, suppressed: true });
    const last = xc.calls.at(-1)!;
    assert.equal(last.method, "PATCH");
    assert.equal(last.body!.active, false);
    assert.equal(last.body!.attributes!.adminSuppressed, true);
    assert.equal(last.body!.attributes!.tipo, "EXAME");
  } finally { xc.restore(); }
});

test("admin: item em uso por dependências → 409 sem exclusão", async (t) => {
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.SUPABASE_URL = "https://demo-project.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  process.env.CLINIC_TENANT_ID = "whatzap-demo";

  const { calls, restore } = mockFetchSequence([
    { body: [ITEM] },
    { body: [{ id: "link-1" }] }, // vínculo médico×especialidade encontrado
    { body: [] }, { body: [] }, { body: [] }, { body: [] },
  ]);
  try {
    await assert.rejects(
      deleteCatalogItem("item-1"),
      (e: unknown) => e instanceof StoreError && e.status === 409,
    );
    // Nenhuma escrita aconteceu — só leituras.
    assert.ok(calls.every(c => c.method === "GET"));
  } finally { restore(); }
});
