import { test } from "node:test";
import assert from "node:assert/strict";
import { matchExamProcedure, matchExamProfessional, dedupeExamSlots, type ExamProcedureOption, type ExamProfessionalOption } from "../../src/lib/clinic/exam-agenda";

const CATALOG: ExamProcedureOption[] = [
  { id: "p-colono", name: "Colonoscopia" },
  { id: "p-endo", name: "Endoscopia" },
  { id: "p-lig", name: "Ligadura Elastica" },
  { id: "p-manometria", name: "Manometria Anorretal" },
];

test("matchExamProcedure: resposta direta 'colonoscopia'", () => {
  assert.equal(matchExamProcedure("colonoscopia", CATALOG)?.id, "p-colono");
});

test("matchExamProcedure: resposta direta 'endoscopia' não confunde com colonoscopia", () => {
  assert.equal(matchExamProcedure("endoscopia", CATALOG)?.id, "p-endo");
});

test("matchExamProcedure: exame dentro de frase maior", () => {
  assert.equal(matchExamProcedure("quero marcar uma colonoscopia", CATALOG)?.id, "p-colono");
  assert.equal(matchExamProcedure("preciso refazer a endoscopia", CATALOG)?.id, "p-endo");
});

test("matchExamProcedure: troca de exame durante a conversa", () => {
  assert.equal(matchExamProcedure("na verdade quero endoscopia", CATALOG)?.id, "p-endo");
});

test("matchExamProcedure: token distintivo de nome composto", () => {
  assert.equal(matchExamProcedure("quero a ligadura", CATALOG)?.id, "p-lig");
  assert.equal(matchExamProcedure("manometria", CATALOG)?.id, "p-manometria");
});

test("matchExamProcedure: mensagem sem exame retorna null", () => {
  assert.equal(matchExamProcedure("bom dia", CATALOG), null);
  assert.equal(matchExamProcedure("1", CATALOG), null);
  assert.equal(matchExamProcedure("", CATALOG), null);
});

test("matchExamProcedure: erro de digitação comum casa de forma inequívoca", () => {
  assert.equal(matchExamProcedure("quero marcar uma coloscopia", CATALOG)?.id, "p-colono");
  assert.equal(matchExamProcedure("coloscopia com dr acacio", CATALOG)?.id, "p-colono");
  assert.equal(matchExamProcedure("endoscopia", CATALOG)?.id, "p-endo");
});

test("matchExamProcedure: erro de digitação ambíguo retorna null", () => {
  const cat: ExamProcedureOption[] = [
    { id: "a", name: "Colonoscopia" },
    { id: "b", name: "Colonoscopia com Sedacao" },
  ];
  // "coloscopia" é compatível com os dois — o fluxo deve perguntar.
  assert.equal(matchExamProcedure("coloscopia", cat), null);
});

test("matchExamProcedure: grafia distante não inventa exame", () => {
  assert.equal(matchExamProcedure("raio x de tórax", CATALOG), null);
  assert.equal(matchExamProcedure("exame de sangue", CATALOG), null);
});

test("matchExamProcedure: prefere o nome mais longo quando há sobreposição", () => {
  const cat: ExamProcedureOption[] = [
    { id: "a", name: "Endoscopia" },
    { id: "b", name: "Endoscopia Digestiva Alta" },
  ];
  assert.equal(matchExamProcedure("endoscopia digestiva alta", cat)?.id, "b");
});

// ---------- matchExamProfessional ----------
const PROS: ExamProfessionalOption[] = [
  { id: "p-acacio", name: "Dr. Acácio" },
  { id: "p-adriana", name: "Dra.Adriana" },
  { id: "p-daniel1", name: "Dr. Daniel" },
  { id: "p-daniel2", name: "Dr. Daniel" },
  { id: "p-claudio", name: "Dr. Cláudio" },
];

test("matchExamProfessional: 'com dr acacio' resolve o médico", () => {
  assert.equal(matchExamProfessional("quero marcar exame de colonoscopia com dr acacio", PROS)?.id, "p-acacio");
});

test("matchExamProfessional: 'marcar exame com dr acacio' sem exame", () => {
  assert.equal(matchExamProfessional("marcar exame com dr acacio", PROS)?.id, "p-acacio");
});

test("matchExamProfessional: dra sem espaço após ponto", () => {
  assert.equal(matchExamProfessional("quero endoscopia com dra.adriana", PROS)?.id, "p-adriana");
});

test("matchExamProfessional: ambiguidade retorna null", () => {
  assert.equal(matchExamProfessional("quero exame com dr daniel", PROS), null);
});

test("matchExamProfessional: mensagem sem médico retorna null", () => {
  assert.equal(matchExamProfessional("quero marcar colonoscopia", PROS), null);
  assert.equal(matchExamProfessional("1", PROS), null);
});

// ---------- dedupeExamSlots ----------
test("dedupeExamSlots: mesmo id não duplica", () => {
  const opts = [
    { id: "s1", startsAt: "2026-12-03T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "s1", startsAt: "2026-12-03T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "s2", startsAt: "2026-12-03T14:30:00Z", professionalId: "a", professionalName: "Dr. A" },
  ];
  const out = dedupeExamSlots(opts);
  assert.equal(out.length, 2);
});

test("dedupeExamSlots: mesmo profissional+início de fontes distintas deduplica", () => {
  const opts = [
    { id: "wa1", startsAt: "2026-12-03T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "xc1", startsAt: "2026-12-03T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "xc2", startsAt: "2026-12-03T14:00:00Z", professionalId: "b", professionalName: "Dr. B" },
  ];
  const out = dedupeExamSlots(opts);
  assert.equal(out.length, 2);
  assert.ok(out.some(o => o.id === "xc2"));
});

test("dedupeExamSlots: horários legítimos de outros dias/profissionais preservados", () => {
  const opts = [
    { id: "s1", startsAt: "2026-12-03T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "s2", startsAt: "2026-12-04T14:00:00Z", professionalId: "a", professionalName: "Dr. A" },
    { id: "s3", startsAt: "2026-12-03T15:00:00Z", professionalId: "b", professionalName: "Dr. B" },
  ];
  assert.equal(dedupeExamSlots(opts).length, 3);
});
