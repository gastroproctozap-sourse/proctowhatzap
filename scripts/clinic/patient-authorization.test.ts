import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { clinicCommand } from "../../src/lib/clinic/commands";
import { issuePatientAuthorization, verifyPatientAuthorization } from "../../src/lib/clinic/patient-authorization";

const secret = "local-test-secret-only";
const verification = { userId: "operator-1", patientId: 7, verificationNote: "Documento conferido presencialmente." };

test("clinic patient authorization binds the patient and operator with short expiry", async t => {
  const token = issuePatientAuthorization(verification, secret, 1_000);

  await t.test("valid signed proof is accepted for the issuing operator and patient", () => {
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-1", patientId: 7 }, secret, 2_000)?.verificationNote, verification.verificationNote);
  });

  await t.test("a client cannot substitute another patient or operator", () => {
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-1", patientId: 8 }, secret, 2_000), null);
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-2", patientId: 7 }, secret, 2_000), null);
  });

  await t.test("expired, tampered, and incorrectly signed proofs are rejected", () => {
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-1", patientId: 7 }, secret, 301_001), null);
    assert.equal(verifyPatientAuthorization(`${token}x`, { userId: "operator-1", patientId: 7 }, secret, 2_000), null);
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-1", patientId: 7 }, "other-secret", 2_000), null);
    assert.equal(verifyPatientAuthorization(token, { userId: "operator-1", patientId: 7 }, undefined, 2_000), null);
  });

  await t.test("attendant verification cannot be minted without explicit identity attestation", () => {
    assert.equal(clinicCommand.safeParse({ action: "authorizePatient", patientId: 7, verificationNote: "Documento conferido." }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "authorizePatient", patientId: 7, identityVerified: false, verificationNote: "Documento conferido." }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "authorizePatient", patientId: 7, identityVerified: true, verificationNote: "no" }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "authorizePatient", patientId: 7, identityVerified: true, verificationNote: "Documento conferido." }).success, true);
  });

  await t.test("requests without server-issued patient authorization are rejected", () => {
    assert.equal(clinicCommand.safeParse({ action: "request", slotId: 169, patientId: 7 }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "request", slotId: 169, patientId: 7, patientAuthorization: token }).success, true);
  });

  await t.test("patient confirmation is required and false consent cannot pass validation", () => {
    assert.equal(clinicCommand.safeParse({ action: "confirm", requestId: 1, note: "Confirmado pelo atendente." }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "confirm", requestId: 1, patientConfirmed: false, note: "Confirmado pelo atendente." }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "confirm", requestId: 1, patientConfirmed: true, note: "ok" }).success, false);
    assert.equal(clinicCommand.safeParse({ action: "confirm", requestId: 1, patientConfirmed: true, note: "Atendente conferiu por telefone." }).success, true);
  });

  await t.test("SQL patient verification is an existence-only read, never a write", async () => {
    const adapter = await readFile(new URL("./query.ps1", import.meta.url), "utf8");
    const action = adapter.match(/'verifyPatient'\s*\{([\s\S]*?)\n\s*\}\s*\n\s*default/)?.[1];
    assert.ok(action);
    assert.match(action, /SELECT CASE WHEN EXISTS[\s\S]*dbo\.Patients WHERE id=TRY_CONVERT\(int,@patientId\)/i);
    assert.doesNotMatch(action, /\b(?:insert|update|delete|merge|exec)\b/i);
    assert.doesNotMatch(action, /\b(?:name|document|phone)\b/i);
  });
});
