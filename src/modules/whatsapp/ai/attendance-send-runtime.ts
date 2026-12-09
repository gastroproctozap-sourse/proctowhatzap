import { attendanceService, requireAttendanceHistoryProvider } from "./attendance-runtime-service";
import { authorizeAttendanceSend } from "./attendance-send-guard";
import type { AttendancePrincipal } from "./attendance-service";
import { ManualSendError } from "./manual-send";
import {
  assertControlledWhatsAppTestRecipient,
  isControlledTestMode,
  isControlledWhatsAppTestSession,
} from "@/lib/runtime-mode";

export function guardAttendanceSend(
  principal: AttendancePrincipal,
  sessionId: string,
  recipients: readonly string[],
  requestId: string | null | undefined,
) {
  const controlledWhatsAppTest = isControlledWhatsAppTestSession(sessionId);
  if (isControlledTestMode() && !controlledWhatsAppTest) {
    throw new ManualSendError(
      "CONTROLLED_TEST_MODE",
      "Message sending is disabled in controlled test mode.",
      503,
    );
  }
  if (controlledWhatsAppTest) {
    try {
      if (principal.authMethod !== "session" || recipients.length !== 1) {
        throw new Error("TF02_TEST_SEND_SCOPE");
      }
      assertControlledWhatsAppTestRecipient(sessionId, recipients[0]);
    } catch {
      throw new ManualSendError("ATTENDANCE_FORBIDDEN", "Only the approved TF-02 text recipient is allowed.", 403);
    }
  }
  if (principal.authMethod === "apiKey") {
    try { requireAttendanceHistoryProvider(); }
    catch { throw new ManualSendError("ATTENDANCE_UNAVAILABLE", "Attendance history key unavailable.", 503); }
  }
  return authorizeAttendanceSend(attendanceService, principal, sessionId, recipients, requestId);
}
