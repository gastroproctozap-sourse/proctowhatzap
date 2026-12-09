import type { ChatState, ResponseJournal } from "./journal";

export async function clearAttendancePause(
  journal: ResponseJournal,
  sessionId: string,
  jid: string,
): Promise<void> {
  const scope = JSON.stringify([sessionId, jid]);
  await journal.locked(scope, async () => {
    const chat = await journal.read<ChatState>(scope);
    if (!chat) return;
    if (
      typeof chat.human !== "boolean" ||
      !Array.isArray(chat.botIds) ||
      chat.botIds.some(id => typeof id !== "string")
    ) {
      throw new Error("ATTENDANCE_JOURNAL_INVALID");
    }
    if (chat.human) await journal.write(scope, { ...chat, human: false });
  });
}
