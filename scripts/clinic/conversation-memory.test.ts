import { test } from "node:test";
import assert from "node:assert/strict";
import { buildConversationMemory, memoryContextLine } from "../../src/lib/clinic/conversation-memory";
import type { ConversationFlowState } from "../../src/lib/clinic/menu-router";

const flow = (over: Partial<ConversationFlowState> = {}): ConversationFlowState => ({
  activeFlow: "consultations",
  data: {},
  step: 5,
  lastQuestion: "slot_selection",
  ...over,
});

test("memória vazia não inventa fatos", () => {
  const m = buildConversationMemory({});
  assert.equal(m.service, undefined);
  assert.equal(m.specialty, undefined);
  assert.equal(memoryContextLine(m), null);
});

test("fatos confirmados do fluxo têm precedência sobre hints", () => {
  const m = buildConversationMemory({
    flowState: flow({
      data: {
        specialtyQuery: "gastroenterologia",
        modality: "particular",
        consultationType: "retorno",
        slotPreference: { date: "2026-11-27", period: "manha" },
        professionalAny: true,
        referredPatient: "third_party",
        patientId: "pat-1",
        patientVerification: "pendente",
      },
    }),
    hints: { specialtyQuery: "proctologia", slotPreference: { period: "tarde" } },
  });
  assert.equal(m.service?.value, "consultation");
  assert.equal(m.service?.status, "confirmed");
  assert.equal(m.specialty?.value, "gastroenterologia");
  assert.equal(m.specialty?.status, "confirmed");
  assert.equal(m.date?.value, "2026-11-27");
  assert.equal(m.period?.value, "manha"); // fluxo vence hint "tarde"
  assert.equal(m.modality?.value, "particular");
  assert.equal(m.consultationType?.value, "retorno");
  assert.equal(m.professionalAny?.value, "any");
  assert.equal(m.referredPatient?.value, "third_party");
  assert.equal(m.patientBound, true);
  assert.equal(m.patientVerification, "pendente");
  assert.equal(m.lastQuestion, "slot_selection");
});

test("hints pré-oferta viram preferência, nunca confirmado", () => {
  const m = buildConversationMemory({
    hints: { specialtyQuery: "gastroenterologia", slotPreference: { period: "manha" }, professionalQuery: "silva" },
  });
  assert.equal(m.specialty?.status, "preference");
  assert.equal(m.professional?.status, "preference");
  assert.equal(m.period?.status, "confirmed"); // slotPreference mesclado é confirmado
  assert.equal(m.activeFlow, undefined);
});

test("análise da mensagem preenche gaps sem fluxo", () => {
  const m = buildConversationMemory({
    analysis: {
      kind: "schedule", service: "consultation", secondaryIntents: [], ambiguities: [],
      specialty: "gastroenterologia", date: "2026-11-28", period: "tarde",
    },
  });
  assert.equal(m.specialty?.status, "preference");
  assert.equal(m.date?.value, "2026-11-28");
  assert.equal(m.period?.value, "tarde");
});

test("oferta de agenda: fresca dentro do TTL, vencida fora", () => {
  const now = new Date("2026-11-26T15:00:00Z");
  const fresh = buildConversationMemory({
    lastAssistant: { content: "A consulta custa R$ 350. Se quiser, já posso verificar os horários disponíveis — é só me dizer.", created_at: "2026-11-26T14:00:00Z" },
    now,
  });
  assert.equal(fresh.lastOffer?.kind, "schedule");
  assert.equal(fresh.lastOffer?.fresh, true);

  const stale = buildConversationMemory({
    lastAssistant: { content: "Se quiser, já posso verificar os horários disponíveis.", created_at: "2026-11-20T14:00:00Z" },
    now,
  });
  assert.equal(stale.lastOffer?.fresh, false);
});

test("memoryContextLine não expõe PII nem ids", () => {
  const m = buildConversationMemory({
    flowState: flow({
      data: {
        specialtyQuery: "gastroenterologia",
        slotPreference: { date: "2026-11-27", period: "manha" },
        patientId: "pat-secret-id",
        patientName: "Ivo Moises",
        cpf: "12345678901",
      },
    }),
  });
  const line = memoryContextLine(m)!;
  assert.match(line, /gastroenterologia/);
  assert.match(line, /2026-11-27/);
  assert.doesNotMatch(line, /Ivo|Moises|pat-secret|12345678901|cpf/i);
});
