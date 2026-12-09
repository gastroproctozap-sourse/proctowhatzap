import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd(), "development");
import { prisma } from "../../src/lib/prisma";

async function main() {
  const byStatus = await prisma.scheduledMessage.groupBy({ by: ["status"], _count: true });
  console.log("BY_STATUS", JSON.stringify(byStatus));
  const pending = await prisma.scheduledMessage.findMany({
    where: { status: { in: ["PENDING", "PROCESSING"] } },
    select: { id: true, sessionId: true, jid: true, content: true, mediaType: true, mediaUrl: true, sendAt: true, cronExpression: true, status: true, createdAt: true },
    orderBy: { sendAt: "asc" },
    take: 50,
  });
  console.log("OPEN_ROWS", pending.length);
  for (const r of pending) {
    console.log(JSON.stringify({ ...r, content: r.content?.slice(0, 80) }));
  }
  const future = await prisma.scheduledMessage.count({ where: { status: "PENDING", sendAt: { gt: new Date() } } });
  const overdue = await prisma.scheduledMessage.count({ where: { status: "PENDING", sendAt: { lte: new Date() } } });
  console.log(JSON.stringify({ future, overdue, now: new Date().toISOString() }));
}
main().finally(() => prisma.$disconnect());
