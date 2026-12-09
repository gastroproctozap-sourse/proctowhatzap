import { prisma } from "@/lib/prisma";

async function main() {
  const session = await prisma.session.findUnique({
    where: { sessionId: "fh8uql" },
    select: { id: true },
  });
  if (!session) throw new Error("session not found");
  const rows = await prisma.conversationAttendance.findMany({
    where: { sessionId: session.id },
    select: { state: true, version: true, assignedUserId: true, remoteJid: true, updatedAt: true },
  });
  console.log("ATTENDANCE", JSON.stringify(rows, (k, v) => typeof v === "bigint" ? Number(v) : v));
}

main().finally(() => prisma.$disconnect());
