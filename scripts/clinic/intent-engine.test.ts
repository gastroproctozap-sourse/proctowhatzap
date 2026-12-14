import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzePatientMessage,
  extractTemporal,
  analysisToConsultationSeed,
  mergePreferences,
} from "../../src/lib/clinic/intent-engine";

// Relógio fixo: quarta-feira, 25/11/2026 (America/Sao_Paulo).
const NOW = new Date("2026-11-25T15:00:00Z"); // 12:00 em SP

test("agendamento com especialidade e período", () => {
  const a = analyzePatientMessage("Quero consulta gastro amanhã cedo", NOW);
  assert.equal(a.kind, "schedule");
  assert.equal(a.service, "consultation");
  assert.equal(a.specialty, "gastroenterologia");
  assert.equal(a.date, "2026-11-26"); // amanhã
  assert.equal(a.period, "manha");    // "cedo" → manhã
});

test("exame específico vai para exame", () => {
  const a = analyzePatientMessage("Preciso agendar uma colonoscopia", NOW);
  assert.equal(a.kind, "schedule");
  assert.equal(a.service, "exam");
});

test("phmetria é exame", () => {
  const a = analyzePatientMessage("Quero fazer uma pHmetria", NOW);
  assert.equal(a.kind, "schedule");
  assert.equal(a.service, "exam");
});

test("retorno é consulta com tipo retorno", () => {
  const a = analyzePatientMessage("Quero marcar um retorno com o procto", NOW);
  assert.equal(a.service, "consultation");
  assert.equal(a.specialty, "proctologia");
  assert.equal(a.consultationType, "retorno");
});

test("pergunta de preço é informativa, não agenda", () => {
  const a = analyzePatientMessage("Quanto custa a consulta de gastro?", NOW);
  assert.equal(a.kind, "info");
  assert.equal(a.infoTopic, "preco");
});

test("preparo é informativo", () => {
  const a = analyzePatientMessage("Como preparo para pHmetria?", NOW);
  assert.equal(a.kind, "info");
  assert.equal(a.infoTopic, "preparo");
});

test("pedido de informação sobre profissional não é agenda", () => {
  // Incidente real: "Gostaria de informações sobre o Dr. Acácio" em etapa
  // de seleção de horário era classificado como schedule (INTENT_SCHEDULE
  // "gostaria" + DR_NAME → consultation) e a continuação devolvia a lista
  // de horários. Pedido explícito de informação sem verbo de ação é info.
  for (const m of [
    "Gostaria de informações sobre o Dr. Acácio",
    "gostaria de saber sobre o dr acacio",
    "Quero informações sobre a clínica",
    "me conta sobre o dr acacio",
  ]) {
    const a = analyzePatientMessage(m, NOW);
    assert.equal(a.kind, "info", m);
  }
});

test("pedido de informação com verbo de ação segue sendo agenda", () => {
  const a = analyzePatientMessage("quero agendar consulta com o dr acacio", NOW);
  assert.equal(a.kind, "schedule");
  assert.equal(a.service, "consultation");
  const b = analyzePatientMessage("gostaria de uma consulta com o Dr. Acácio", NOW);
  assert.equal(b.kind, "schedule");
});

test("pergunta de valor com substantivo de serviço é info, não agenda", () => {
  // "quero saber o valor da consulta" tem INTENT_SCHEDULE + service, mas é
  // dúvida — antes caía em schedule por falta de ACTION_SCHEDULE.
  const a = analyzePatientMessage("quero saber o valor da consulta", NOW);
  assert.equal(a.kind, "info");
  assert.equal(a.infoTopic, "preco");
});

test("mensagem composta: agenda + preço", () => {
  const a = analyzePatientMessage("Quero marcar gastro, mas antes queria saber o preço. Só posso pela manhã.", NOW);
  // Intenção principal = agendamento; preço é intenção secundária.
  assert.equal(a.kind, "schedule");
  assert.ok(a.secondaryIntents.includes("info"));
  assert.equal(a.service, "consultation");
  assert.equal(a.specialty, "gastroenterologia");
  assert.equal(a.period, "manha");
});

test("ambiguidade: 'quero fazer gastro' esclarece", () => {
  const a = analyzePatientMessage("Quero fazer gastro.", NOW);
  assert.ok(a.ambiguities.includes("service_unclear"));
});

test("'quero agendar com o gastro' NÃO é ambíguo (agendar+especialidade → consulta)", () => {
  const a = analyzePatientMessage("Quero agendar com o gastro.", NOW);
  assert.equal(a.kind, "schedule");
  assert.equal(a.service, "consultation");
  assert.equal(a.ambiguities.length, 0);
});

test("datas relativas", () => {
  assert.equal(extractTemporal("amanhã", NOW).date, "2026-11-26");
  assert.equal(extractTemporal("depois de amanhã", NOW).date, "2026-11-27");
  assert.equal(extractTemporal("hoje", NOW).date, "2026-11-25");
  assert.equal(extractTemporal("dia 30/11", NOW).date, "2026-11-30");
  // 25/11/2026 é quarta → próxima segunda = 30/11
  assert.equal(extractTemporal("próxima segunda", NOW).weekday, 1);
  assert.equal(extractTemporal("próxima segunda", NOW).nextWeek, true);
  assert.equal(extractTemporal("quinta de manhã", NOW).weekday, 4);
  assert.equal(extractTemporal("quinta de manhã", NOW).period, "manha");
  assert.equal(extractTemporal("semana que vem", NOW).nextWeek, true);
});

test("horário mínimo: 'depois das 14h'", () => {
  const t = extractTemporal("só consigo depois das 14h", NOW);
  assert.equal(t.minHour, 14);
});

test("preferência por qualquer médico", () => {
  const a = analyzePatientMessage("Pode ser qualquer médico", NOW);
  assert.equal(a.professionalAny, true);
});

test("médico nomeado", () => {
  const a = analyzePatientMessage("quero consulta com dr. Silva", NOW);
  assert.equal(a.professionalQuery, "silva");
});

test("paciente referido: 'para minha mãe'", () => {
  const a = analyzePatientMessage("Quero agendar para minha mãe", NOW);
  assert.equal(a.referredPatient, "third_party");
  assert.equal(a.kind, "schedule");
});

test("modalidade convênio com plano", () => {
  const a = analyzePatientMessage("quero consulta pelo convênio Unimed", NOW);
  assert.equal(a.modality, "convenio");
  assert.equal(a.convenioName, "Unimed");
});

test("alteração de agenda não é novo agendamento", () => {
  const a = analyzePatientMessage("quero mudar para as dez", NOW);
  assert.equal(a.kind, "schedule_change");
});

test("handoff explícito", () => {
  const a = analyzePatientMessage("quero falar com a recepção", NOW);
  assert.equal(a.kind, "handoff");
  assert.equal(a.wantsHuman, true);
});

test("analysisToConsultationSeed produz campos do fluxo", () => {
  const a = analyzePatientMessage("Quero consulta gastro amanhã cedo, particular", NOW);
  const seed = analysisToConsultationSeed(a);
  assert.equal((seed.slotPreference as any).date, "2026-11-26");
  assert.equal((seed.slotPreference as any).period, "manha");
  assert.equal(seed.specialtyQuery, "gastroenterologia");
  assert.equal(seed.modality, "particular");
});

test("mergePreferences: mais recente prevalece", () => {
  const base = { period: "manha" as const, date: "2026-11-26" };
  const merged = mergePreferences(base, { period: "tarde" as const });
  assert.equal(merged.period, "tarde");
  assert.equal(merged.date, "2026-11-26");
});

test("horário por extenso: 'para as dez' → minHour 10", () => {
  assert.equal(extractTemporal("quero mudar para as dez", NOW).minHour, 10);
  assert.equal(extractTemporal("prefiro às 14h", NOW).minHour, 14);
  // "para uma consulta" NÃO é horário
  assert.equal(extractTemporal("quero agendar para uma consulta", NOW).minHour, undefined);
});

// ---------- Perguntas sobre atributos do profissional → info (RAG) ----------

test("'dr X tem mestrado?' é info, não agenda — 'tem' é cópula", () => {
  for (const q of [
    "dr acacio tem mestrado",
    "o dr acacio tem mestrado?",
    "o dr acacio é especialista?",
    "a dra tem CRM?",
    "o médico tem doutorado?",
    "dr acacio é titular do colégio?",
    "o dr acacio é mestre?",
  ]) {
    const a = analyzePatientMessage(q, NOW);
    assert.equal(a.kind, "info", `"${q}" deveria ser info, veio ${a.kind}`);
  }
});

test("pedidos de agenda com profissional continuam schedule", () => {
  for (const q of [
    "quero agendar consulta com dr acacio",
    "tem horário com o dr acacio na sexta?",
    "dr acacio tem horário de manhã?",
    "quero médico especialista em proctologia",
    "preciso marcar retorno com o dr acacio",
    "tem doutor disponível sábado?",
  ]) {
    const a = analyzePatientMessage(q, NOW);
    assert.equal(a.kind, "schedule", `"${q}" deveria ser schedule, veio ${a.kind}`);
  }
});
