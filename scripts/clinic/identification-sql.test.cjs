/* eslint @typescript-eslint/no-require-imports: "off" */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
if (process.env.WA_AKG_ALLOW_INTEGRATION_TESTS !== 'true') {
  throw new Error('This SQL Server integration test requires WA_AKG_ALLOW_INTEGRATION_TESTS=true.');
}
function query(payload) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('scripts/clinic/query.ps1')], { input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true, timeout: 30000 });
  assert.equal(result.status, 0, 'Adaptador demo deve responder sem falha');
  return JSON.parse(result.stdout.replace(/^\uFEFF/, ''));
}
function counts() {
  const script = "$c=New-Object System.Data.SqlClient.SqlConnection 'Server=.\\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True'; try{$c.Open();$q=$c.CreateCommand();$q.CommandText='SELECT CONCAT((SELECT COUNT(*) FROM dbo.Patients),CHAR(124),(SELECT COUNT(*) FROM dbo.AppointmentRequests))';[Console]::Write($q.ExecuteScalar())}finally{$c.Dispose()}";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0); return result.stdout.trim();
}
function demoPatientFacts() {
  const script = "$c=New-Object System.Data.SqlClient.SqlConnection 'Server=.\\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True'; try{$c.Open();$q=$c.CreateCommand();$q.CommandText=\"SELECT id,name,CONVERT(varchar(10),birthDate,23) birthDate,CAST(CASE WHEN phone=CONCAT('550000000000',id) THEN 1 ELSE 0 END AS bit) syntheticDemoPhone,CAST(CASE WHEN id IN (2,3) AND document=CONCAT('DEMO00',id) THEN 1 ELSE 0 END AS bit) legacyDocumentMarker FROM dbo.Patients WHERE id IN (1,2,3) ORDER BY id FOR JSON PATH\";[Console]::Write($q.ExecuteScalar())}finally{$c.Dispose()}";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, 'Pré-check somente de leitura deve consultar os pacientes DEMO');
  return JSON.parse(result.stdout);
}
function identifyPatientOneByStoredCpf() {
  const script = "$c=New-Object System.Data.SqlClient.SqlConnection 'Server=.\\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True'; try{$c.Open();$q=$c.CreateCommand();$q.CommandText='SELECT document FROM dbo.Patients WHERE id=1';[Console]::Write($q.ExecuteScalar())}finally{$c.Dispose()}";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, 'Leitura do documento sintético deve permanecer local');
  const cpf = result.stdout.trim();
  if (!/^\d{11}$/.test(cpf)) throw new Error('Documento sintético não possui formato CPF válido.');
  return query({ action: 'identify', cpf }).outcome;
}
const demoPatientIdentities = new Map([
  [1, { name: 'Ana Paciente Demo', birthDate: '1985-04-15' }],
  [2, { name: 'Bruno Paciente Demo', birthDate: '1990-08-22', legacyDocumentMarker: true }],
  [3, { name: 'Carla Paciente Demo', birthDate: '1978-12-10', legacyDocumentMarker: true }],
]);
function isDemoFixturePatient(patient) {
  const expected = demoPatientIdentities.get(patient.id);
  return Boolean(expected)
    && patient.name === expected.name
    && patient.birthDate === expected.birthDate
    && patient.syntheticDemoPhone === true
    && (!expected.legacyDocumentMarker || patient.legacyDocumentMarker === true);
}
test('read-only SQL demo identification integration', async t => {
  const before = counts();
  await t.test('demo pre-check accepts only the three verified fixture identities', () => {
    const patients = demoPatientFacts();
    assert.deepEqual(patients.map(patient => patient.id), [1, 2, 3]);
    assert.ok(patients.every(isDemoFixturePatient));
    assert.equal(isDemoFixturePatient({
      id: 4,
      name: 'Ana Paciente Demo',
      birthDate: '1985-04-15',
      syntheticDemoPhone: true,
      legacyDocumentMarker: true,
    }), false);
    assert.equal(isDemoFixturePatient({
      id: 1,
      name: 'Ana Paciente Demo',
      birthDate: '1985-04-15',
      syntheticDemoPhone: true,
      legacyDocumentMarker: false,
    }), true);
  });
  await t.test('verified demo identities remain identifiable without relying on the document marker', () => {
    for (const patient of demoPatientFacts()) {
      assert.equal(isDemoFixturePatient(patient), true);
      assert.equal(query({ action: 'identify', fullName: patient.name, birthDate: patient.birthDate }).outcome, 'candidate');
    }
  });
  await t.test('exact existing phone returns only a candidate classification', () => {
    const data = query({ action: 'identify', phone: '5500000000001' });
    assert.equal(data.outcome, 'candidate'); assert.deepEqual(Object.keys(data), ['outcome']);
  });
  await t.test('unknown phone is distinguished from technical error', () => {
    assert.equal(query({ action: 'identify', phone: '559999999999999' }).outcome, 'not_found');
  });
  await t.test('valid CPF is accepted with and without punctuation', () => {
    assert.equal(query({ action: 'identify', cpf: '12345678909' }).outcome, 'not_found');
    assert.equal(query({ action: 'identify', cpf: '123.456.789-09' }).outcome, 'not_found');
  });
  await t.test('the stored synthetic CPF still identifies patient 1 without displaying it', () => {
    assert.equal(identifyPatientOneByStoredCpf(), 'candidate');
  });
  await t.test('invalid CPF is rejected by identifier outcome before database access', () => {
    assert.deepEqual(query({ action: 'identify', cpf: '000.000.000-00' }), { outcome: 'not_found' });
  });
  await t.test('a matching name cannot override a divergent valid CPF', () => {
    assert.equal(query({ action: 'identify', fullName: 'Ana Paciente Demo', cpf: '529.982.247-25' }).outcome, 'not_found');
  });
  await t.test('exact full name reuses the restricted existing adapter', () => {
    assert.equal(query({ action: 'identify', fullName: 'Ana Paciente Demo' }).outcome, 'candidate');
  });
  await t.test('partial name and SQL injection cannot enumerate patients', () => {
    assert.equal(query({ action: 'identify', fullName: 'Ana' }).outcome, 'not_found');
    assert.equal(query({ action: 'identify', fullName: "' OR 1=1 --" }).outcome, 'not_found');
  });
  await t.test('public availability contains no patient or appointment request data', () => {
    const data = query({ action: 'availability' });
    assert.ok(!('requests' in data));
    for (const slot of data.slots || []) assert.deepEqual(Object.keys(slot).sort(), ['professional', 'service', 'specialty', 'startsAt', 'status'].sort());
  });
  await t.test('homologated overview still responds with professionals and slots', () => {
    const data = query({ action: 'overview' });
    assert.ok(Array.isArray(data.professionals)); assert.ok(Array.isArray(data.slots));
  });
  await t.test('no patient or appointment request is created or duplicated', () => {
    assert.equal(counts(), before);
  });
});
