import { clinicId, rpc } from "./store";

export type ScheduledMessageState =
  | "PENDING"
  | "PROCESSING"
  | "SENT"
  | "FAILED"
  | "UNKNOWN_REVIEW"
  | "UNTRACKED_REVIEW";

export type ScheduledMessageClaim = {
  status: ScheduledMessageState;
  claimed: boolean;
  attempt_count: number;
};

type Rpc = <T>(name: string, body: Record<string, unknown>) => Promise<T>;

export function createScheduledMessageStateStore(
  callRpc: Rpc = rpc,
  tenant: () => string = clinicId
) {
  return {
    async claim(scheduleId: string, allowNew: boolean) {
      if (!scheduleId.trim()) throw new Error("SCHEDULE_ID_REQUIRED");
      return callRpc<ScheduledMessageClaim>("wa_claim_scheduled_message", {
        p_clinic: tenant(),
        p_schedule_id: scheduleId,
        p_allow_new: allowNew,
      });
    },
    async finish(
      scheduleId: string,
      attemptCount: number,
      outcome: "PENDING" | "SENT" | "FAILED" | "UNKNOWN_REVIEW",
      errorCode?: string
    ) {
      if (!scheduleId.trim()) throw new Error("SCHEDULE_ID_REQUIRED");
      if (!Number.isInteger(attemptCount) || attemptCount < 1) throw new Error("ATTEMPT_COUNT_REQUIRED");
      return callRpc<boolean>("wa_finish_scheduled_message", {
        p_clinic: tenant(),
        p_schedule_id: scheduleId,
        p_attempt_count: attemptCount,
        p_outcome: outcome,
        p_error_code: errorCode ?? null,
      });
    },
  };
}

export const scheduledMessageState = createScheduledMessageStateStore();
