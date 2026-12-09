import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSyncPlan } from "../../src/lib/clinic/sync-service";
import type { SqlServerExport } from "../../src/lib/clinic/sqlserver-export";
import { isOriginProfessional } from "../../src/lib/clinic/agenda-store";

// ---------- Identidade canônica do médico ----------

test("isOriginProfessional: somente source_id MED:* é médico de origem", () => {
  assert.equal(isOriginProfessional({ source_id: "MED:1" }), true);
  assert.equal(isOriginProfessional({ source_id: "MED:999" }), true);
  assert.equal(isOriginProfessional({ source_id: "PROF:4" }), false);
  assert.equal(isOriginProfessional({ source_id: "WAAGK:PROF:gastro" }), false);
  assert.equal(isOriginProfessional({ source_id: "E2-PROF-1" }), false);
  assert.equal(isOriginProfessional({ source_id: null }), false);
  assert.equal(isOriginProfessional({}), false);
});

// ---------- buildSyncPlan: nenhum vestígio de PROF/demo agenda ----------

const EXPORT: SqlServerExport = {
  exportedAt: "2026-12-10T00:00:00.000Z",
  database: "WhatzapClinicDemo",
  specialties: [
    { ESPECID: 1, DESCRICAO: "Gastroenterologia", ativo: true, fixtureOnly: true },
    { ESPECID: 2, DESCRICAO: "Inativa", ativo: false, fixtureOnly: true },
  ],
  medicos: [
    { MEDICOID: 1, CRM: "12345", NOME: "Dr. Gastroenterologista DEMO", TIPO: "M", ativo: true, fixtureOnly: true },
    { MEDICOID: 9, CRM: "x", NOME: "Dr. Inativo", TIPO: "M", ativo: false, fixtureOnly: true },
  ],
  medicoSpec: [
    { MEDICOID: 1, ESPECID: 1, PADRAO: "S", fixtureOnly: true },
  ],
  convenios: [
    { CONVENIOID: 1, CONVENIOCOD: "UNIMED", DESCRICAO: "Unimed DEMO", ativo: true, fixtureOnly: true },
  ],
  convenioPlanos: [
    { CONVENIOID: 1, PLANOID: 1, PLANODESCRICAO: "Enfermaria", ativo: true, fixtureOnly: true },
  ],
  procedimentos: [
    { id: 1, codigo: "COLONO", descricao: "Colonoscopia", especialidadeId: 1, tipo: "EXAME", ativo: true, fixtureOnly: true },
  ],
  patients: [],
  appointmentRequests: [],
};

test("buildSyncPlan emite médicos exclusivamente como MED:{MEDICOID}", () => {
  const plan = buildSyncPlan(EXPORT);
  const profs = plan.catalog.filter(c => c.kind === "PROFESSIONAL");
  // Médico inativo é preservado no catálogo com active=false (identidade
  // MED:{id} mantida; não habilita regras nem oferta).
  assert.equal(profs.length, 2);
  const ativo = profs.find(p => p.sourceId === "MED:1");
  assert.equal(ativo?.name, "Dr. Gastroenterologista DEMO");
  assert.equal(ativo?.active, true);
  const inativo = profs.find(p => p.sourceId === "MED:9");
  assert.equal(inativo?.active, false);
});

test("buildSyncPlan converte HORARIOS xsql em slots XCLINIC determinísticos", () => {
  const plan = buildSyncPlan({
    ...EXPORT,
    database: "xsql",
    specialties: [], medicoSpec: [], convenioPlanos: [], procedimentos: [],
    medicos: [{ MEDICOID: 4, CRM: "TESTE000004", NOME: "Dr. Daniel", TIPO: "M", ativo: true, fixtureOnly: false }],
    convenios: [],
    livros: [{ LIVROID: 1, DESCRICAO: "AGENDA DR DANIEL", UNIDADEID: 1, PERIODOUTILIZACAO: 30 }],
    livroMedicos: [{ LIVROID: 1, MEDICOID: 4 }],
    livroIntervalos: [{ LIVROID: 1, CONTADOR: 1, INTERVALO: 30 }],
    horarios: [
      { LIVROID: 1, DATA: "2026-12-07T00:00:00.0000000", HORA: 630, CONTADOR: 1, STATUS: "L", HORREQID: null },
      { LIVROID: 1, DATA: "2026-12-07T00:00:00.0000000", HORA: 700, CONTADOR: 1, STATUS: "O", HORREQID: 9 },
      { LIVROID: 1, DATA: "2026-12-07T00:00:00.0000000", HORA: 730, CONTADOR: 1, STATUS: "F", HORREQID: null },
      { LIVROID: 9, DATA: "2026-12-07T00:00:00.0000000", HORA: 800, CONTADOR: 1, STATUS: "L", HORREQID: null },
    ],
    patients: [], appointmentRequests: [],
  });
  assert.equal(plan.slots.length, 4);
  const livre = plan.slots[0];
  assert.equal(livre.sourceSlotKey, "XSQL:1:2026-12-07:630:1");
  assert.equal(livre.professionalIdKey, "MED:4");
  assert.equal(livre.sourceBookId, "1");
  assert.equal(livre.sourceScheduleId, "1");
  assert.equal(livre.startsAt, "2026-12-07T06:30:00-03:00");
  assert.equal(livre.endsAt, "2026-12-07T10:00:00.000Z");
  assert.equal(livre.status, "AVAILABLE");
  assert.equal(livre.sourceStatus, "L");
  assert.equal(plan.slots[1].status, "BOOKED");
  assert.equal(plan.slots[1].sourceStatus, "O");
  assert.equal(plan.slots[2].status, "BLOCKED");
  // Livro sem vínculo em LIVINTLIMMEDICOS → slot sem professionalIdKey
  // (importado com professional_id=null, não ofertável).
  assert.equal(plan.slots[3].professionalIdKey, undefined);
});

test("buildSyncPlan não emite PROF:*, PROFSPEC:* nem DEMO:*", () => {
  const plan = buildSyncPlan(EXPORT);
  for (const item of plan.catalog) {
    assert.ok(!item.sourceId.startsWith("PROF:"), `source_id PROF proibido: ${item.sourceId}`);
    assert.ok(!item.sourceId.startsWith("PROFSPEC:"), `source_id PROFSPEC proibido: ${item.sourceId}`);
  }
  assert.equal(plan.slots.length, 0, "slots demo não podem ser importados");
  assert.equal(plan.appointments.length, 0, "agendamentos demo não podem ser importados");
  assert.equal(plan.patients.length, 0, "pacientes demo não podem ser importados");
});

test("buildSyncPlan decodifica HORA em segundos (agenda real XClinic)", () => {
  const plan = buildSyncPlan({
    ...EXPORT,
    database: "xsql",
    specialties: [], medicoSpec: [], convenioPlanos: [], procedimentos: [], convenios: [], medicos: [],
    livros: [{ LIVROID: 3, DESCRICAO: "AGENDA REAL", UNIDADEID: 1, PERIODOUTILIZACAO: 15 }],
    livroMedicos: [], livroIntervalos: [{ LIVROID: 3, CONTADOR: 0, INTERVALO: 15 }],
    horarios: [
      { LIVROID: 3, DATA: "2026-12-07", HORA: 28800, CONTADOR: 0, STATUS: "L", HORREQID: null },
      { LIVROID: 3, DATA: "2026-12-07", HORA: 29700, CONTADOR: 0, STATUS: "L", HORREQID: null },
      { LIVROID: 3, DATA: "2026-12-07", HORA: 46800, CONTADOR: 0, STATUS: "L", HORREQID: null },
    ],
    patients: [], appointmentRequests: [],
  });
  assert.equal(plan.slots.length, 3);
  assert.equal(plan.slots[0].startsAt, "2026-12-07T08:00:00-03:00");
  assert.equal(plan.slots[1].startsAt, "2026-12-07T08:15:00-03:00");
  assert.equal(plan.slots[2].startsAt, "2026-12-07T13:00:00-03:00");
  assert.equal(plan.slots[0].endsAt, "2026-12-07T11:15:00.000Z"); // 08:00-03:00 +15min
});

test("buildSyncPlan emite pacientes e agendamentos oficiais a partir de HORARIOS+PACIENTE", () => {
  const plan = buildSyncPlan({
    ...EXPORT,
    database: "xsql",
    specialties: [], medicoSpec: [], convenioPlanos: [], procedimentos: [], convenios: [], medicos: [],
    horarios: [
      { LIVROID: 1, DATA: "2026-12-07", HORA: 630, CONTADOR: 1, STATUS: "O", HORREQID: 9 },
      { LIVROID: 1, DATA: "2026-12-07", HORA: 700, CONTADOR: 1, STATUS: "L", HORREQID: null },
    ],
    appointments: [
      // Agendamento confirmado — gera paciente + appointment.
      { LIVROID: 1, DATA: "2026-12-07", HORA: 630, CONTADOR: 1, STATUS: "O", HORREQID: 9, PACIENTEID: 1, UNIDADEID: 1, NOME: "Maria Silva", DOCUMENTO: "123.456.789-00", DDD: "91", TELEFONE: "999887766", DATANASC: "1990-05-10" },
      // Mesmo paciente em outro horário — paciente não duplica.
      { LIVROID: 1, DATA: "2026-12-08", HORA: 700, CONTADOR: 1, STATUS: "O", HORREQID: 10, PACIENTEID: 1, UNIDADEID: 1, NOME: "Maria Silva", DOCUMENTO: "123.456.789-00", DDD: "91", TELEFONE: "999887766", DATANASC: "1990-05-10" },
      // STATUS != 'O' nunca vira agendamento oficial.
      { LIVROID: 1, DATA: "2026-12-09", HORA: 800, CONTADOR: 1, STATUS: "B", HORREQID: 11, PACIENTEID: 2, UNIDADEID: 1, NOME: "Joao", DOCUMENTO: null, DDD: null, TELEFONE: null, DATANASC: null },
      // Sem paciente resolvido — descartado.
      { LIVROID: 1, DATA: "2026-12-09", HORA: 830, CONTADOR: 1, STATUS: "O", HORREQID: 12, PACIENTEID: null, UNIDADEID: null, NOME: null, DOCUMENTO: null, DDD: null, TELEFONE: null, DATANASC: null },
    ],
    patients: [], appointmentRequests: [],
  });
  assert.equal(plan.patients.length, 1);
  assert.equal(plan.patients[0].sourcePatientId, "PAC:1:1");
  assert.equal(plan.patients[0].fullName, "Maria Silva");
  assert.equal(plan.patients[0].phone, "91999887766");
  assert.equal(plan.patients[0].document, "123.456.789-00");
  assert.equal(plan.appointments.length, 2);
  const appt = plan.appointments[0];
  assert.equal(appt.sourceAppointmentKey, "XSQLA:9");
  assert.equal(appt.slotKey, "XSQL:1:2026-12-07:630:1");
  assert.equal(appt.patientKey, "PAC:1:1");
  assert.equal(appt.status, "CONFIRMED");
  assert.equal(plan.appointments[1].sourceAppointmentKey, "XSQLA:10");
});

test("buildSyncPlan usa HORARIOS.MEDREAID como vínculo autoritativo do slot", () => {
  const plan = buildSyncPlan({
    ...EXPORT,
    database: "xsql",
    specialties: [], medicoSpec: [], convenioPlanos: [], procedimentos: [], convenios: [],
    medicos: [
      { MEDICOID: 4, CRM: "A", NOME: "Dr. Acacio", TIPO: "A", ativo: true, fixtureOnly: false },
      { MEDICOID: 9, CRM: "B", NOME: "Dr. Daniel", TIPO: "A", ativo: true, fixtureOnly: false },
    ],
    livros: [],
    // Vínculo legado aponta livro 3 → MED:4, mas MEDREAID diz MED:9.
    livroMedicos: [{ LIVROID: 3, MEDICOID: 4 }],
    livroIntervalos: [],
    horarios: [
      { LIVROID: 3, DATA: "2026-12-07", HORA: 28800, CONTADOR: 0, STATUS: "L", HORREQID: null, MEDREAID: 9 },
      { LIVROID: 3, DATA: "2026-12-07", HORA: 30600, CONTADOR: 0, STATUS: "L", HORREQID: null, MEDREAID: null },
    ],
    patients: [], appointmentRequests: [],
  });
  assert.equal(plan.slots[0].professionalIdKey, "MED:9", "MEDREAID prevalece sobre LIVINTLIMMEDICOS");
  assert.equal(plan.slots[1].professionalIdKey, "MED:4", "sem MEDREAID cai no vínculo legado do livro");
});

test("buildSyncPlan preserva vínculos MEDICOESPEC → MED + ESPEC", () => {
  const plan = buildSyncPlan(EXPORT);
  const link = plan.catalog.find(c => c.kind === "PROFESSIONAL_SPECIALTY");
  assert.ok(link);
  assert.equal(link?.professionalIdKey, "MED:1");
  assert.equal(link?.specialtyIdKey, "ESPEC:1");
});
