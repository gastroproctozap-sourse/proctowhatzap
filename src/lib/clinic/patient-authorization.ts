import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_LIFETIME_MS = 5 * 60 * 1000;

export type PatientAuthorization = {
  userId: string;
  patientId: number;
  issuedAt: number;
  expiresAt: number;
  verificationNote: string;
};

function signature(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

function encode(value: PatientAuthorization): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

export function issuePatientAuthorization(
  input: Omit<PatientAuthorization, "issuedAt" | "expiresAt">,
  secret: string | undefined,
  now = Date.now(),
): string {
  if (!secret) throw new Error("CLINIC_AUTH_SECRET_REQUIRED");
  const verificationNote = input.verificationNote.trim().replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ");
  if (!input.userId || !Number.isSafeInteger(input.patientId) || input.patientId <= 0
    || verificationNote.length < 5 || verificationNote.length > 80) {
    throw new Error("CLINIC_PATIENT_VERIFICATION_INVALID");
  }
  const payload = encode({ ...input, verificationNote, issuedAt: now, expiresAt: now + TOKEN_LIFETIME_MS });
  return `${payload}.${signature(payload, secret).toString("base64url")}`;
}

export function verifyPatientAuthorization(
  token: string,
  expected: { userId: string; patientId: number },
  secret: string | undefined,
  now = Date.now(),
): PatientAuthorization | null {
  if (!secret || !token || token.length > 2048) return null;
  const [payload, encodedSignature, ...extra] = token.split(".");
  if (!payload || !encodedSignature || extra.length) return null;

  try {
    const actualSignature = Buffer.from(encodedSignature, "base64url");
    const expectedSignature = signature(payload, secret);
    if (actualSignature.length !== expectedSignature.length
      || !timingSafeEqual(actualSignature, expectedSignature)) return null;

    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<PatientAuthorization>;
    if (claims.userId !== expected.userId || claims.patientId !== expected.patientId
      || !Number.isSafeInteger(claims.issuedAt) || !Number.isSafeInteger(claims.expiresAt)
      || (claims.issuedAt as number) > now || (claims.expiresAt as number) <= now
      || (claims.expiresAt as number) - (claims.issuedAt as number) !== TOKEN_LIFETIME_MS
      || typeof claims.verificationNote !== "string"
      || claims.verificationNote.length < 5 || claims.verificationNote.length > 80) return null;

    return claims as PatientAuthorization;
  } catch {
    return null;
  }
}
