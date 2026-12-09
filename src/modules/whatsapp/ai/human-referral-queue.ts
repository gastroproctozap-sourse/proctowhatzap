import type { AttendancePrincipal, AttendanceService } from "./attendance-service";
import type { ResponseJournal } from "./journal";
import type { Receipt } from "./journal";

export async function hasHumanReferral(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<boolean> {
  const referral = (await journal.listHumanReferrals(sessionId))
    .find(entry => entry.jid === jid);
  if (!referral) return false;
  const receipt = await journal.read<Receipt>(
    JSON.stringify([sessionId, jid, referral.messageId]),
  );
  return receipt?.status === "human" && receipt.decision === "human_request";
}

export async function listActiveHumanReferrals(
  journal: ResponseJournal,
  service: Pick<AttendanceService, "getAttendance" | "getAttendanceForAssume">,
  principal: AttendancePrincipal,
  sessionId: string,
): Promise<string[]> {
  const referrals = await journal.listHumanReferrals(sessionId);
  const active: string[] = [];
  for (const referral of referrals) {
    const receipt = await journal.read<Receipt>(
      JSON.stringify([sessionId, referral.jid, referral.messageId]),
    );
    if (receipt?.status !== "human" || receipt.decision !== "human_request") continue;
    const attendance = await service.getAttendance(principal, sessionId, referral.jid);
    if (attendance.ok) {
      if (attendance.value.state === "AUTOMATED") active.push(referral.jid);
      continue;
    }
    if (attendance.error !== "FORBIDDEN") continue;
    const assumable = await service.getAttendanceForAssume(principal, sessionId, referral.jid);
    if (assumable.ok && assumable.value.state === "AUTOMATED") active.push(referral.jid);
  }
  return active;
}
