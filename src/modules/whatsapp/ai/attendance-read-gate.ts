import type { AttendancePrincipal, AttendanceService } from "./attendance-service";

// Database/read failures are indistinguishable from an active human for dispatch.
export async function attendanceBlocksAutomation(
  service: Pick<AttendanceService, "getAttendance">,
  principal: AttendancePrincipal,
  sessionExternalId: string,
  remoteJid: string,
): Promise<boolean> {
  try {
    const result = await service.getAttendance(principal, sessionExternalId, remoteJid);
    return !result.ok || result.value.state !== "AUTOMATED";
  } catch {
    return true;
  }
}

// This only gates the immediate dispatch; it is not an atomic scheduling claim.
export async function dispatchIfAutomated(
  isBlocked: () => Promise<boolean>,
  dispatch: () => Promise<unknown>,
): Promise<boolean> {
  let blocked: boolean;
  try {
    blocked = await isBlocked();
  } catch {
    return false;
  }
  if (blocked) return false;
  await dispatch();
  return true;
}
