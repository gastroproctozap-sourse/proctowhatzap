import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveSlotKind,
  effectiveSlotKind,
  slotOffersKind,
  SLOT_KINDS,
} from "../../src/lib/clinic/slot-agenda";

// ---------- deriveSlotKind: classe a partir do serviço espelhado ----------

test("deriveSlotKind mapeia prefixos do serviço de origem", () => {
  assert.equal(deriveSlotKind("CONSULTATION: Consulta médica"), "CONSULTA");
  assert.equal(deriveSlotKind("EXAM: Ultrassonografia"), "EXAME");
  assert.equal(deriveSlotKind("PROCEDURE: Ligadura"), "PROCEDIMENTO");
  assert.equal(deriveSlotKind("SURGERY: Cirurgia"), "CIRURGIA");
  assert.equal(deriveSlotKind("CONSULTA: algo"), "CONSULTA");
  assert.equal(deriveSlotKind("EXAME: phmetria"), "EXAME");
});

test("deriveSlotKind retorna null para serviço ausente ou sem prefixo", () => {
  assert.equal(deriveSlotKind(null), null);
  assert.equal(deriveSlotKind(undefined), null);
  assert.equal(deriveSlotKind(""), null);
  assert.equal(deriveSlotKind("Teste Etapa2 Consulta"), null);
  assert.equal(deriveSlotKind("qualquer texto"), null);
});

// ---------- effectiveSlotKind: override do atendente prevalece ----------

test("effectiveSlotKind: override manual tem prioridade sobre o serviço", () => {
  const slot = { service: "CONSULTATION: Consulta" };
  assert.equal(effectiveSlotKind(slot, { classification: "BLOQUEADO" }), "BLOQUEADO");
  assert.equal(effectiveSlotKind(slot, { classification: "EXAME" }), "EXAME");
  assert.equal(effectiveSlotKind(slot, null), "CONSULTA");
  assert.equal(effectiveSlotKind(slot, undefined), "CONSULTA");
});

test("effectiveSlotKind: slot sem classe derivada e sem override = null", () => {
  assert.equal(effectiveSlotKind({ service: "texto livre" }, null), null);
});

// ---------- slotOffersKind: regras de oferta por tipo ----------

test("CONSULTA só é ofertada em horário classificado CONSULTA", () => {
  assert.equal(slotOffersKind("CONSULTA", "CONSULTA"), true);
  assert.equal(slotOffersKind("EXAME", "CONSULTA"), false);
  assert.equal(slotOffersKind("PROCEDIMENTO", "CONSULTA"), false);
  assert.equal(slotOffersKind("CIRURGIA", "CONSULTA"), false);
  assert.equal(slotOffersKind("BLOQUEADO", "CONSULTA"), false);
  assert.equal(slotOffersKind(null, "CONSULTA"), false);
});

test("BLOQUEADO nunca é ofertado para nenhum tipo", () => {
  for (const wanted of SLOT_KINDS) {
    assert.equal(slotOffersKind("BLOQUEADO", wanted), false, `BLOQUEADO não pode ser ofertado como ${wanted}`);
  }
});

test("EXAME/PROCEDIMENTO/CIRURGIA respeitam a classe exata", () => {
  assert.equal(slotOffersKind("EXAME", "EXAME"), true);
  assert.equal(slotOffersKind("CONSULTA", "EXAME"), false);
  assert.equal(slotOffersKind("PROCEDIMENTO", "PROCEDIMENTO"), true);
  assert.equal(slotOffersKind("CIRURGIA", "CIRURGIA"), true);
  assert.equal(slotOffersKind("CIRURGIA", "PROCEDIMENTO"), false);
});

test("classe indeterminada nunca é ofertada", () => {
  for (const wanted of SLOT_KINDS) {
    assert.equal(slotOffersKind(null, wanted), false);
  }
});
