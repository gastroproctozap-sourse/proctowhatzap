import { test } from "node:test";
import assert from "node:assert/strict";
import {
  detectSocialIntent,
  isSideQuestion,
  isInformationalIntent,
  isScheduleChangeRequest,
  isCompoundQuestionWithScheduling,
  expandAbbreviations,
  GREETING_REPLY,
  FAREWELL_REPLY,
  CONTINUE_OFFER,
} from "../../src/lib/clinic/conversation-style";

test("saudação pura → greeting", () => {
  for (const m of ["Bom dia", "bom dia!", "Boa tarde", "boa noite.", "Olá", "oi", "Opa, tudo bem?", "Oi, tudo bem?"]) {
    assert.equal(detectSocialIntent(m), "greeting", m);
  }
});

test("saudação com pedido NÃO é greeting puro", () => {
  for (const m of ["Bom dia, quero agendar uma consulta", "Olá, quanto custa?", "Bom dia! Pode me ajudar?"]) {
    assert.equal(detectSocialIntent(m), null, m);
  }
});

test("despedida → farewell", () => {
  for (const m of [
    "Não, obrigado.",
    "obrigado", "Obrigada!", "valeu", "tudo bem, obrigado",
    "era só isso", "só isso, obrigado", "nada mais", "pode deixar",
    "tchau", "até mais", "flw", "certo, obrigado", "ok, obrigado",
  ]) {
    assert.equal(detectSocialIntent(m), "farewell", m);
  }
});

test("respostas de fluxo NÃO são farewell", () => {
  for (const m of ["sim", "não", "ok", "1", "segunda de manhã", "particular", "Unimed", "nome completo"]) {
    assert.equal(detectSocialIntent(m), null, m);
  }
});

test("respostas humanas têm conteúdo", () => {
  assert.match(GREETING_REPLY, /Procto Gastro/);
  assert.match(GREETING_REPLY, /Como posso ajudar/);
  assert.match(FAREWELL_REPLY, /Prazer|prazer/);
  assert.match(CONTINUE_OFFER, /mais alguma coisa/);
});

test("pergunta lateral durante fluxo → isSideQuestion", () => {
  for (const m of [
    "Quanto custa uma consulta com gastro?",
    "Como é o preparo da colonoscopia?",
    "Vocês aceitam Unimed?",
    "Qual o endereço da clínica?",
    "O Dr. Silva é gastroenterologista?",
    "tem estacionamento?",
    "vocês funcionam sábado?",
  ]) {
    assert.equal(isSideQuestion(m), true, m);
  }
});

test("respostas de fluxo NÃO são side question", () => {
  for (const m of [
    "1", "2", "sim", "não", "particular", "convênio Unimed",
    "primeira consulta", "segunda de manhã", "de manhã?",
    "pode ser de tarde?", "Dr. Silva", "João da Silva",
    "amanhã às 14h", "manhã", "tarde",
  ]) {
    assert.equal(isSideQuestion(m), false, m);
  }
});

test("pergunta lateral com abreviação → isSideQuestion", () => {
  for (const m of ["Qto tá o gastro?", "oq é a colonoscopia?", "pq preciso de jejum?"]) {
    assert.equal(isSideQuestion(m), true, m);
  }
});

test("intenção composta: pergunta + agenda", () => {
  for (const m of [
    "Quero agendar uma consulta, mas antes: qual o valor?",
    "Posso marcar exame? Como é o preparo?",
    "Quanto custa? Quero agendar gastro de manhã",
  ]) {
    assert.equal(isCompoundQuestionWithScheduling(m), true, m);
  }
  for (const m of [
    "Quanto custa uma consulta?",
    "Qual o endereço da clínica?",
    "Quero agendar uma consulta",
    "Como é o preparo da colonoscopia?",
  ]) {
    assert.equal(isCompoundQuestionWithScheduling(m), false, m);
  }
});

test("abreviações são expandidas para busca", () => {
  assert.equal(expandAbbreviations("Qto tá o gastro?"), "quanto tá o gastro?");
  assert.equal(expandAbbreviations("pq vc não tem dq?"), "porque voce não tem de quanto?");
  assert.equal(expandAbbreviations("sem abreviação aqui"), "sem abreviação aqui");
});

test("intenção informativa sem ? → isInformationalIntent", () => {
  for (const m of [
    "gostaria de saber sobre preparo de exame de phmetria",
    "ph metria",
    "preparo da colonoscopia",
    "quero saber o valor da consulta",
    "aceita convênio?",
    "como é o preparo da phmetria",
    "esse exame precisa de jejum",
    "quais médicos atendem gastro?",
    "a clínica cobre convênio unimed",
  ]) {
    assert.equal(isInformationalIntent(m), true, m);
  }
  for (const m of [
    "quero retorno",
    "primeira consulta",
    "segunda de manhã",
    "quero agendar uma consulta",
    "preciso marcar exame",
    "Dr. Silva",
    "sim",
    "qual o seu nome?",
    "Meu nome é João Silva",
  ]) {
    assert.equal(isInformationalIntent(m), false, m);
  }
});

test("grafias de exame são normalizadas para busca", () => {
  assert.equal(expandAbbreviations("preparo da ph metria"), "preparo da phmetria");
  assert.equal(expandAbbreviations("exame de ph-metria"), "exame de phmetria");
});

test("pedido de alteração de agenda → isScheduleChangeRequest", () => {
  for (const m of [
    "Quero o horário das 10h do dia 25.",
    "quero remarcar minha consulta",
    "posso trocar o horário?",
    "quero mudar para outro horário",
    "preciso adiantar minha consulta",
  ]) {
    assert.equal(isScheduleChangeRequest(m), true, m);
  }
  for (const m of [
    "quanto custa a consulta?",
    "quero agendar uma consulta",
    "qual o horário de funcionamento?",
    "sim",
  ]) {
    assert.equal(isScheduleChangeRequest(m), false, m);
  }
});

test("pergunta composta: múltiplas solicitações informativas", async () => {
  const { isCompoundKnowledgeQuestion } = await import("../../src/lib/clinic/conversation-style");
  for (const m of [
    "Tem estacionamento? Quanto custa a consulta?",
    "tem estacionamento e me fala o preço da consulta",
    "Qual o endereço? E qual o telefone?",
  ]) {
    assert.equal(isCompoundKnowledgeQuestion(m), true, m);
  }
  for (const m of [
    "Quanto custa a consulta?",
    "Tem estacionamento?",
    "Gostaria de informações sobre o Dr. Acácio.",
    "quero agendar uma consulta",
    "2",
  ]) {
    assert.equal(isCompoundKnowledgeQuestion(m), false, m);
  }
});
