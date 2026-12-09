import { ManualSendError } from "./manual-send";
import type { AttendancePrincipal, AttendanceService } from "./attendance-service";

type SendService = Pick<AttendanceService, "authorizeDashboardSend" | "getAttendance" | "pauseForApiKeySend">;

export async function authorizeAttendanceSend(
  service: SendService,
  principal: AttendancePrincipal,
  sessionId: string,
  recipients: readonly string[],
  requestId: string | null | undefined,
): Promise<void> {
  const jids = [...new Set(recipients)];
  if (!jids.length || jids.some(jid => typeof jid !== "string" || !jid.trim())) {
    throw new ManualSendError("ATTENDANCE_FORBIDDEN", "Invalid destination.", 403);
  }
  try {
    // Validate every recipient before any API-key intervention or transport.
    for (const jid of jids) {
      if (principal.authMethod === "session") {
        const result = await service.authorizeDashboardSend(principal, sessionId, jid);
        if (!result.ok || !result.value.allowed) throw new ManualSendError("ATTENDANCE_FORBIDDEN", "Attendance access denied.", 403);
      } else {
        const result = await service.getAttendance(principal, sessionId, jid);
        if (!result.ok) throw new ManualSendError("ATTENDANCE_FORBIDDEN", "Attendance access denied.", 403);
      }
    }
    if (principal.authMethod === "apiKey") {
      if (!requestId) throw new ManualSendError("INVALID_IDEMPOTENCY_KEY", "A valid Idempotency-Key is required.", 400);
      for (const jid of jids) {
        const result = await service.pauseForApiKeySend(principal, sessionId, jid, requestId, new Date().toISOString());
        if (!result.ok) throw new ManualSendError("ATTENDANCE_FORBIDDEN", "Attendance access denied.", 403);
      }
    }
  } catch (error) {
    if (error instanceof ManualSendError) throw error;
    throw new ManualSendError("ATTENDANCE_UNAVAILABLE", "Attendance authorization unavailable.", 503);
  }
}
