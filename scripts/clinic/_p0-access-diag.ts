import { prisma } from "../../src/lib/prisma";
async function main() {
  const session = await prisma.session.findUnique({ where: { sessionId: "fh8uql" }, select: { id: true, userId: true } });
  console.log("SESSION", JSON.stringify(session));
  const accesses = await prisma.sessionAccess.findMany({
    where: { sessionId: session!.id },
    select: { userId: true, canHandle: true, user: { select: { email: true, role: true, name: true } } },
  });
  console.log("ACCESSES", JSON.stringify(accesses, null, 1));
  const owner = await prisma.user.findUnique({ where: { id: session!.userId }, select: { email: true, role: true } });
  console.log("OWNER", JSON.stringify(owner));
}
main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
