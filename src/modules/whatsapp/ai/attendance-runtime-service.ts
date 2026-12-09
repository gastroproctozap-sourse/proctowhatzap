import { prisma } from "@/lib/prisma";
import { AttendanceService } from "./attendance-service";
import { PrismaAttendanceRepository } from "./prisma-attendance-repository";
import { getAttendanceHistoryKey } from "./attendance-history-key";

// Read-only operations and guarded access revocation do not use history keys.
// Mutations fail closed when the dedicated history key is unavailable.
export function requireAttendanceHistoryProvider(): void {
  getAttendanceHistoryKey();
}

export const attendanceService = new AttendanceService({
  repository: new PrismaAttendanceRepository(prisma),
  historyKeyForSession: () => getAttendanceHistoryKey(),
});
