import { createResponseJournal } from "../src/modules/whatsapp/ai/journal";
import { clearAttendancePause } from "../src/modules/whatsapp/ai/attendance-journal";

async function main() {
  const sessionId = "fh8uql";
  const jid = "559196324825@s.whatsapp.net";

  const journal = createResponseJournal();
  const scope = JSON.stringify([sessionId, jid]);

  const chat = await journal.read<{ human: boolean; botIds: string[] }>(scope);
  console.log("Estado atual:", chat);

  await clearAttendancePause(journal, sessionId, jid);

  const after = await journal.read<{ human: boolean; botIds: string[] }>(scope);
  console.log("Estado após limpeza:", after);
}

main().catch((e) => {
  console.error("Erro:", e);
  process.exit(1);
});
