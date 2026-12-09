import type { AttendanceSnapshot } from "./attendance-domain";

export function attendanceDto(snapshot: AttendanceSnapshot) {
  return {
    state: snapshot.state,
    assignedUserId: snapshot.assignedUserId,
    version: snapshot.version,
  };
}
