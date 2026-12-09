import { test } from "node:test";
import assert from "node:assert/strict";
import { directPriceExcerptAnswer, directKnowledgeAnswer, directPriceAnswer, type KnowledgeSource } from "../../src/lib/knowledge/rag";

const src = (title: string, content: string, similarity = 0.9): KnowledgeSource => ({
  document_id: title, version: 1, title, source: "base", content, similarity,
});

const EXAMES_TABLE = src("VALOR DE EXAMES", [
  "IMPENDANCIOPHMETRIA DE 24H = R$1.650,00",
  "PH METRIA 01 CANAL = R$ 900,00",
  "PH METRIA 02 CANAIS = R$1.000,00",
  "MANOMETRIA ESOFÁGICA = R$900,00",
  "MANOMETRIA ANORRETAL = R$ 900,00",
  "COLONOSCOPIA =R$ 1.250,00",
].join("\n"));

const CONSULTAS_TABLE = src("VALOR DE CONSULTAS MÉDICAS", [
  "CONSULTA COM DR. ACÁCIO = R$900,00",
  "CONSULTA DEMAIS MÉDICOS = R$450,00",
  "CONSULTA NUTRICIONISTA = R$350,00",
  "CONSULTA DOMICILIAR R$ 1.000,00",
].join("\n"), 0.8);

const GASTRO_PRICE = src("PREÇO Gastroenterologia", "A consulta de gastroenterologia custa R$ 450,00.", 0.7);

// ---------- directPriceExcerptAnswer ----------

test("excerpt: pergunta de exame específico retorna só a linha correspondente", () => {
  const r = directPriceExcerptAnswer("Qual o valor do exame de impedanciopHmetria?", [EXAMES_TABLE, CONSULTAS_TABLE, GASTRO_PRICE]);
  assert.equal(r, "IMPENDANCIOPHMETRIA DE 24H = R$1.650,00 [1].");
});

test("excerpt: grafia divergente ('impedância de 24 horas') resolve a mesma linha", () => {
  const r = directPriceExcerptAnswer("Quanto custa a impedância de 24 horas?", [EXAMES_TABLE]);
  assert.equal(r, "IMPENDANCIOPHMETRIA DE 24H = R$1.650,00 [1].");
});

test("excerpt: 'metria' não vaza para linhas PH METRIA", () => {
  const r = directPriceExcerptAnswer("Qual o valor da impedanciometria?", [EXAMES_TABLE]);
  assert.equal(r, "IMPENDANCIOPHMETRIA DE 24H = R$1.650,00 [1].");
});

test("excerpt: 'phmetria' não vaza para impedanciopHmetria (substring interna)", () => {
  // Incidente real: "phmetria" casava dentro do token "impedanciophmetria"
  // e respondia o exame errado. O match exige fronteira de token.
  const r = directPriceExcerptAnswer("Quanto custa pHmetria?", [EXAMES_TABLE]);
  assert.match(r ?? "", /PH METRIA 01 CANAL = R\$ 900,00/);
  assert.match(r ?? "", /PH METRIA 02 CANAIS = R\$1\.000,00/);
  assert.doesNotMatch(r ?? "", /IMPENDANCIOPHMETRIA/);
});

test("excerpt: entidade multi-token ('PH METRIA') casa na forma compacta", () => {
  const r = directPriceExcerptAnswer("Valor do exame de pHmetria", [EXAMES_TABLE]);
  assert.match(r ?? "", /PH METRIA/);
  assert.doesNotMatch(r ?? "", /IMPENDANCIOPHMETRIA|MANOMETRIA|COLONOSCOPIA/);
});

test("excerpt: atributo de contagem seleciona a modalidade pedida", () => {
  const dois = directPriceExcerptAnswer("Quanto custa pHmetria de dois canais?", [EXAMES_TABLE]);
  assert.equal(dois, "PH METRIA 02 CANAIS = R$1.000,00 [1].");
  const um = directPriceExcerptAnswer("Quanto custa pHmetria 01 canal?", [EXAMES_TABLE]);
  assert.equal(um, "PH METRIA 01 CANAL = R$ 900,00 [1].");
});

test("excerpt: 'um canal' (artigo) não filtra — mostra as modalidades", () => {
  const r = directPriceExcerptAnswer("Quanto custa pHmetria de um canal?", [EXAMES_TABLE]);
  assert.match(r ?? "", /PH METRIA 01 CANAL/);
  assert.match(r ?? "", /PH METRIA 02 CANAIS/);
});

test("excerpt: atributo de duração resolve impedanciopHmetria 24h", () => {
  const r = directPriceExcerptAnswer("Quanto custa impedanciopHmetria de 24 horas?", [EXAMES_TABLE]);
  assert.equal(r, "IMPENDANCIOPHMETRIA DE 24H = R$1.650,00 [1].");
});

test("excerpt: termos múltiplos exigem cobertura total — manometria anorretal não mistura variantes", () => {
  // Incidente real (produção 11/30): "manometria anorretal" devolvia
  // esofágica + alta res + anorretal porque bastava UM termo casar.
  const r = directPriceExcerptAnswer("Qual o valor da manometria anorretal?", [EXAMES_TABLE]);
  assert.equal(r, "MANOMETRIA ANORRETAL = R$ 900,00 [1].");
});

test("excerpt: termo único ambíguo mantém as variantes do item", () => {
  const r = directPriceExcerptAnswer("Quanto custa a manometria?", [EXAMES_TABLE]);
  assert.match(r ?? "", /MANOMETRIA ESOFÁGICA/);
  assert.match(r ?? "", /MANOMETRIA ANORRETAL/);
});

test("excerpt: 'valor do exame de X' não zera por termo fraco", () => {
  // "exame" é termo fraco — no passe estrito ele não pode impedir o match.
  const r = directPriceExcerptAnswer("Qual o valor do exame de manometria anorretal?", [EXAMES_TABLE]);
  assert.equal(r, "MANOMETRIA ANORRETAL = R$ 900,00 [1].");
});

test("excerpt: consulta com médico específico retorna só a linha dele", () => {
  const r = directPriceExcerptAnswer("Qual o valor da consulta com o Dr. Acácio?", [CONSULTAS_TABLE, EXAMES_TABLE]);
  assert.equal(r, "CONSULTA COM DR. ACÁCIO = R$900,00 [1].");
});

test("excerpt: pergunta genérica de consulta retorna as linhas de consulta", () => {
  const r = directPriceExcerptAnswer("Qual o valor da consulta?", [CONSULTAS_TABLE, EXAMES_TABLE, GASTRO_PRICE]);
  assert.match(r ?? "", /CONSULTA COM DR\. ACÁCIO = R\$900,00/);
  assert.match(r ?? "", /CONSULTA DOMICILIAR R\$ 1\.000,00/);
  assert.doesNotMatch(r ?? "", /IMPENDANCIOPHMETRIA|COLONOSCOPIA/);
});

test("excerpt: especialidade restringe à fonte correspondente", () => {
  const r = directPriceExcerptAnswer("quanto custa a consulta com gastro", [GASTRO_PRICE, CONSULTAS_TABLE]);
  assert.equal(r, "A consulta de gastroenterologia custa R$ 450,00 [1].");
});

test("excerpt: item ausente não inventa valor", () => {
  const r = directPriceExcerptAnswer("Quanto custa a ressonância magnética?", [EXAMES_TABLE, CONSULTAS_TABLE]);
  assert.equal(r, null);
});

test("excerpt: sem termo de item retorna null (cai no fluxo anterior)", () => {
  const r = directPriceExcerptAnswer("Quanto custa?", [CONSULTAS_TABLE]);
  assert.equal(r, null);
  // Pergunta 100% genérica também não tem termo para o caminho conservador.
  const single = src("PREÇO", "A consulta custa R$ 350,00.");
  assert.equal(directPriceAnswer("Quanto custa?", [single]), null);
});

// ---------- Prioridade do assunto atual sobre o envelope "Contexto:" ----------
// Incidente real: "Tem onde deixar o carro na clínica? Quanto custa?" durante
// agendamento devolveu a tabela de preços de consultas — a entidade herdada
// do contexto ("consulta de gastroenterologia") elegia o documento errado.
// O assunto explícito da mensagem atual tem prioridade absoluta; o contexto
// só supre termos quando a mensagem não traz nenhum (anáfora).

const ESTACIONAMENTO = src("ESTACIONAMENTO", "Temos estacionamento valor R$10,00 h", 0.85);

test("excerpt: contexto de consulta não contamina pergunta sobre estacionamento", () => {
  const q = "Tem onde deixar o carro na clínica? Quanto custa?\nContexto: o paciente pergunta o preço da consulta de gastroenterologia; contexto do atendimento: fluxo de consultas ativo";
  const r = directPriceExcerptAnswer(q, [ESTACIONAMENTO, CONSULTAS_TABLE, GASTRO_PRICE]);
  assert.equal(r, null, "não pode devolver preço de consulta para pergunta sobre carro");
});

test("price answer: contexto de exame não contamina pergunta sobre estacionamento", () => {
  const q = "Tem onde deixar o carro? Quanto custa?\nContexto: item citado: \"phmetria\"";
  const r = directPriceAnswer(q, [ESTACIONAMENTO]);
  assert.equal(r, null);
});

test("excerpt: anáfora legítima ainda resolve pelo contexto", () => {
  const q = "Quanto custa?\nContexto: item citado: \"phmetria\"";
  const r = directPriceExcerptAnswer(q, [ESTACIONAMENTO, EXAMES_TABLE]);
  assert.match(r ?? "", /PH METRIA/);
});

test("excerpt: assunto explícito novo vence entidade do contexto", () => {
  const q = "Quanto custa o estacionamento?\nContexto: contexto do atendimento: fluxo de consultas ativo, especialidade gastroenterologia";
  const r = directPriceExcerptAnswer(q, [ESTACIONAMENTO, GASTRO_PRICE]);
  assert.equal(r, "Temos estacionamento valor R$10,00 h [1].");
});

// ---------- Aderência pergunta↔documento no verbatim ----------
// Incidente real: "Quais exames a clínica realiza?" devolvia verbatim o
// preparo de manometria e "e a colonoscopia, como funciona?" devolvia
// orientações pós-exame — o termo constava no corpo, mas o documento não
// era sobre o assunto perguntado. O verbatim exige o termo no TÍTULO.

const MANO_PREP_DOC = src("PREPARO EXAME: MANOMETRIA ESOFAGICA",
  "ANTES DO EXAME: suspender medicamentos. NO DIA DO EXAME: jejum.", 0.8);
const POS_EXAME_DOC = src("Orientações após exame",
  "ALIMENTAÇÃO Após chegar em casa, iniciar uma dieta leve. A colonoscopia exige acompanhamento.", 0.7);
const CLINICA_DOC = src("SOBRE A CLINICA PROCTO GASTRO",
  "A clínica realiza colonoscopia, endoscopia, manometria e phmetria.", 0.6);

test("directKnowledge: pergunta de lista não herda verbatim de preparo", () => {
  const r = directKnowledgeAnswer("Quais exames a clínica realiza?", [MANO_PREP_DOC, POS_EXAME_DOC, CLINICA_DOC]);
  assert.equal(r, null, "deve ir ao LLM — nenhum documento é titulado sobre exames da clínica");
});

test("directKnowledge: 'como funciona' não herda verbatim de orientação pós-exame", () => {
  const r = directKnowledgeAnswer("e a colonoscopia, como funciona?", [POS_EXAME_DOC, CLINICA_DOC]);
  assert.equal(r, null);
});

test("directKnowledge: verbatim legítimo preservado quando termo está no título", () => {
  const r = directKnowledgeAnswer("Gostaria de informações sobre o Dr. Acácio", [
    src("sobre o Dr Acácio", "Dr. Acácio Centeno – Membro Titular do Colégio Brasileiro de Cirurgiões.", 0.9),
  ]);
  assert.match(r ?? "", /Membro Titular/);
});

// ---------- Pergunta composta ----------

test("composta: duas perguntas nunca usam resposta direta de item único", () => {
  const q = "Tem estacionamento? Quanto custa a consulta?";
  assert.equal(directPriceExcerptAnswer(q, [ESTACIONAMENTO, CONSULTAS_TABLE]), null);
  assert.equal(directPriceAnswer(q, [ESTACIONAMENTO]), null);
  assert.equal(directKnowledgeAnswer(q, [ESTACIONAMENTO, CLINICA_DOC]), null);
});

// ---------- directKnowledgeAnswer: cobertura de entidade ----------

const MANOMETRIA_PREP = src("PREPARO EXAME: MANOMETRIA ESOFAGICA",
  "1 - ANTES DO EXAME PARAR DE TOMAR AS MEDICAÇÕES. 2- NO DIA DO EXAME FICAR EM JEJUM.");
const APOS_EXAME = src("Orientações após exame",
  "ALIMENTAÇÃO Após chegar em casa, iniciar uma dieta leve. MEDICAÇÃO Após o exame o paciente pode retomar a medicação habitual.");

test("directKnowledge: 'preparo de esofagia' não valida manometria esofágica", () => {
  const r = directKnowledgeAnswer("Por favor, me envie o preparo de esofagia", [MANOMETRIA_PREP]);
  assert.equal(r, null);
});

test("directKnowledge: termo distintivo cobre fonte única → verbatim", () => {
  const r = directKnowledgeAnswer("preparo de manometria esofágica", [MANOMETRIA_PREP]);
  assert.match(r ?? "", /JEJUM/);
  assert.match(r ?? "", /\[1\]\./);
});

test("directKnowledge: entidade coberta por duas fontes não escolhe uma", () => {
  const other = src("PREPARO MANOMETRIA ANORRETAL", "Antes do exame jejum de 8 horas.");
  const r = directKnowledgeAnswer("preparo de manometria", [MANOMETRIA_PREP, other]);
  assert.equal(r, null);
});

test("directKnowledge: tabela de preços não responde pergunta de preparo", () => {
  const r = directKnowledgeAnswer("preparo de endoscopia digestiva alta", [APOS_EXAME, EXAMES_TABLE]);
  assert.equal(r, null);
});

test("directKnowledge: pergunta institucional sem entidade usa termo de tópico", () => {
  const address = src("Endereço", "A clínica fica na Avenida Presidente Vargas, 1000.");
  const r = directKnowledgeAnswer("qual o endereço da clínica", [address]);
  assert.match(r ?? "", /Avenida Presidente Vargas/);
});
