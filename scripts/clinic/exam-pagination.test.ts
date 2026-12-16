import "./_attend-test-env";
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMenuOption, handleContinuationMessage, type ClinicAttendOps, type ConversationFlowState, type MenuOption } from "../../src/lib/clinic/menu-router";
import { MAIN_MENU_REPLY } from "../../src/lib/clinic/conversation-style";
import type { ExamAgendaOps, ExamProcedureOption } from "../../src/lib/clinic/exam-agenda";

// Paginação da lista de exames — 5 por página, "9" avança, "0" volta ao
// menu, numeração reinicia por página e a seleção sempre resolve o id
// real do catálogo (nunca o índice da página).

const examsOption: MenuOption = { id: "exams", name: "Exames", via: "menu" };
const emptyQuery = <T,>(_payload: Record<string, unknown>): Promise<T> => Promise.resolve({} as T);

const catalogOf = (n: number, prefix = "Exame"): ExamProcedureOption[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p-${i + 1}`,
    name: `${prefix} ${String(i + 1).padStart(2, "0")}`,
    modalidade: "AMBAS" as const,
  }));

function opsFor(catalog: ExamProcedureOption[]): ExamAgendaOps {
  return {
    listCatalog: async () => catalog,
    listSlots: async () => [{ id: "slot-1", startsAt: "2027-01-05T13:00:00.000Z", professionalName: "Dr. Alfa", professionalId: "prof-1" }],
    listProfessionals: async () => [{ id: "prof-1", name: "Dr. Alfa", modalidade: "AMBAS" as const }],
  };
}

const attendOps = (catalog: ExamProcedureOption[]): ClinicAttendOps => ({ exams: opsFor(catalog) });

const start = (catalog: ExamProcedureOption[]) =>
  handleMenuOption(examsOption, [], null, emptyQuery, attendOps(catalog));

const cont = (message: string, state: ConversationFlowState, catalog: ExamProcedureOption[]) =>
  handleContinuationMessage(message, [message], state, emptyQuery, attendOps(catalog));

const pageOf = (state: ConversationFlowState) => state.data.examPage ?? 0;

// ---------- Tamanhos de catálogo ----------

test("catálogo vazio: handoff/aviso sem lista", async () => {
  const r = await start([]);
  assert.equal(r.newState.data.examOptions, undefined);
  assert.match(r.response, /recepção|não foi possível|não há exames/i);
});

test("1 exame: lista simples sem paginação", async () => {
  const r = await start(catalogOf(1));
  assert.match(r.response, /1️⃣ Exame 01/);
  assert.doesNotMatch(r.response, /Próxima página|Voltar|Página \d de \d/);
  assert.equal(r.newState.data.examOptions?.length, 1);
});

test("5 exames: todos na página 1, sem paginação", async () => {
  const r = await start(catalogOf(5));
  for (let i = 1; i <= 5; i++) assert.match(r.response, new RegExp(`${i}️⃣ Exame 0${i}`));
  assert.doesNotMatch(r.response, /Próxima página|0️⃣ Voltar|Página \d de \d/);
});

test("6 exames: página 1 de 2 com navegação", async () => {
  const r = await start(catalogOf(6));
  assert.match(r.response, /5️⃣ Exame 05/);
  assert.doesNotMatch(r.response, /Exame 06/);
  assert.match(r.response, /9️⃣ Próxima página/);
  assert.match(r.response, /0️⃣ Voltar/);
  assert.match(r.response, /Página 1 de 2/);
  assert.equal(pageOf(r.newState), 0);
});

test("10 exames: duas páginas completas", async () => {
  const r = await start(catalogOf(10));
  assert.match(r.response, /Página 1 de 2/);
  assert.doesNotMatch(r.response, /Exame 06/);
});

test("16 exames: quatro páginas, última com 1 item", async () => {
  const catalog = catalogOf(16);
  let state = (await start(catalog)).newState;
  assert.match((await cont("9", state, catalog))!.response, /Página 2 de 4/);
  state = (await cont("9", state, catalog))!.newState;
  state = (await cont("9", state, catalog))!.newState;
  const last = (await cont("9", state, catalog))!;
  // "9" na última página não avança — continua na página 4
  assert.match(last.response, /Página 4 de 4/);
  assert.match(last.response, /1️⃣ Exame 16/);
  assert.doesNotMatch(last.response, /9️⃣ Próxima página/);
  assert.match(last.response, /0️⃣ Voltar/);
  assert.equal(pageOf(last.newState), 3);
});

// ---------- Navegação ----------

test("navegar até a última página e voltar com 9/0", async () => {
  const catalog = catalogOf(10);
  const state = (await start(catalog)).newState;
  const p2 = (await cont("9", state, catalog))!;
  assert.match(p2.response, /Página 2 de 2/);
  assert.match(p2.response, /1️⃣ Exame 06/);
  assert.match(p2.response, /5️⃣ Exame 10/);
  assert.doesNotMatch(p2.response, /9️⃣ Próxima página/);
  assert.equal(pageOf(p2.newState), 1);
  // "9" na última página: permanece
  const again = (await cont("9", p2.newState, catalog))!;
  assert.match(again.response, /Página 2 de 2/);
  assert.equal(pageOf(again.newState), 1);
});

test("0 retorna ao menu principal e encerra o fluxo", async () => {
  const catalog = catalogOf(10);
  const state = (await start(catalog)).newState;
  const r = (await cont("0", state, catalog))!;
  assert.equal(r.response, MAIN_MENU_REPLY);
  assert.equal(r.newState.activeFlow, null);
});

test("0/9 não são paginação com 5 ou menos exames", async () => {
  const catalog = catalogOf(5);
  const state = (await start(catalog)).newState;
  const r9 = (await cont("9", state, catalog))!;
  // Sem paginação exibida, "9" não é navegação — segue o caminho normal
  // (não identificou exame → re-lista).
  assert.equal(r9.newState.step, 1);
  assert.equal(r9.newState.data.examOptions?.length, 5);
});

// ---------- Seleção ----------

test("seleção numérica na página 2 resolve o id real", async () => {
  const catalog = catalogOf(10);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState;
  const r = (await cont("2", state, catalog))!;
  assert.match(r.response, /Anotado: Exame 07/);
  assert.equal(r.newState.data.examProcedureId, "p-7");
  assert.equal(r.newState.data.examType, "Exame 07");
  assert.equal(r.newState.data.awaitingModality, true);
});

test("seleção numérica na página 3 de catálogo com 16 exames", async () => {
  const catalog = catalogOf(16);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState;
  state = (await cont("9", state, catalog))!.newState;
  // Página 3 = Exames 11-15; "3" → Exame 13
  const r = (await cont("3", state, catalog))!;
  assert.match(r.response, /Anotado: Exame 13/);
  assert.equal(r.newState.data.examProcedureId, "p-13");
});

test("número fora da página atual não seleciona exame de outra página", async () => {
  const catalog = catalogOf(6);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState; // página 2: só Exame 06
  const r = (await cont("2", state, catalog))!;
  // "2" não existe na página 2 → não identificou → re-lista a página atual
  assert.equal(r.newState.data.examProcedureId, undefined);
  assert.match(r.response, /Não identifiquei o exame/);
  assert.match(r.response, /Página 2 de 2/);
});

test("seleção por nome de exame de outra página", async () => {
  const catalog = catalogOf(10);
  const state = (await start(catalog)).newState; // página 1
  const r = (await cont("Exame 09", state, catalog))!;
  assert.match(r.response, /Anotado: Exame 09/);
  assert.equal(r.newState.data.examProcedureId, "p-9");
});

test("erro de digitação seleciona exame pelo matcher", async () => {
  const catalog: ExamProcedureOption[] = [
    ...catalogOf(5, "Exame"),
    { id: "p-phm", name: "IMPENDANCIOPHMETRIA DE 24H", modalidade: "AMBAS" },
  ];
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState; // página 2: Exames 06? não — p-phm é o 6º
  const r = (await cont("Impendaciophmetria", state, catalog))!;
  assert.match(r.response, /Anotado: IMPENDANCIOPHMETRIA DE 24H/);
  assert.equal(r.newState.data.examProcedureId, "p-phm");
});

test("ambiguidade apresenta opções numeradas para confirmação", async () => {
  const catalog: ExamProcedureOption[] = [
    { id: "p-m1", name: "Manometria Anorretal", modalidade: "AMBAS" },
    { id: "p-m2", name: "Manometria Esofágica", modalidade: "AMBAS" },
  ];
  const state = {
    activeFlow: "exams" as const,
    step: 1,
    data: {},
  };
  const r = (await cont("manometria", state, catalog))!;
  assert.match(r.response, /mais de um exame/i);
  assert.match(r.response, /1️⃣ Manometria Anorretal/);
  assert.match(r.response, /2️⃣ Manometria Esofágica/);
  assert.equal(r.newState.data.examProcedureId, undefined);
  const r2 = (await cont("2", r.newState, catalog))!;
  assert.equal(r2.newState.data.examProcedureId, "p-m2");
});

// ---------- Continuidade e preservação ----------

test("Agendar após selecionar exame em página 2 preserva o ID", async () => {
  const catalog = catalogOf(10);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState;
  state = (await cont("2", state, catalog))!.newState; // Exame 07 selecionado
  const r = (await cont("Agendar", state, catalog))!;
  assert.match(r.response, /Vamos continuar com o agendamento de Exame 07/);
  assert.match(r.response, /convênio ou particular/i);
  assert.doesNotMatch(r.response, /Consulta/i);
  assert.equal(r.newState.data.examProcedureId, "p-7");
  assert.equal(r.newState.data.awaitingModality, true);
});

test("9/0 na etapa de modalidade não são paginação", async () => {
  const catalog = catalogOf(10);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState;
  state = (await cont("2", state, catalog))!.newState; // step 3 awaitingModality
  assert.equal(state.step, 3);
  const r9 = (await cont("9", state, catalog))!;
  assert.match(r9.response, /convênio ou particular/i);
  assert.equal(r9.newState.data.examProcedureId, "p-7");
  const r0 = (await cont("0", state, catalog))!;
  assert.match(r0.response, /convênio ou particular/i);
  assert.equal(r0.newState.activeFlow, "exams");
});

test("estado da página sobrevive à re-lista por exame não identificado", async () => {
  const catalog = catalogOf(10);
  let state = (await start(catalog)).newState;
  state = (await cont("9", state, catalog))!.newState; // página 2
  const r = (await cont("xyz inexistente", state, catalog))!;
  assert.match(r.response, /Não identifiquei o exame/);
  assert.match(r.response, /Página 2 de 2/);
  assert.equal(pageOf(r.newState), 1);
});
