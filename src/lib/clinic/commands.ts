import { z } from "zod";

const id = z.number().int().positive();
const note = z.string().trim().min(5).max(500);

export const clinicCommand = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("authorizePatient"),
    patientId: id,
    identityVerified: z.literal(true),
    verificationNote: z.string().trim().min(5).max(80),
  }),
  z.object({
    action: z.literal("request"),
    slotId: id,
    patientId: id,
    patientAuthorization: z.string().min(1).max(2048),
  }),
  z.object({ action: z.literal("confirm"), requestId: id, patientConfirmed: z.literal(true), note }),
  z.object({ action: z.literal("cancel"), requestId: id }),
]);
