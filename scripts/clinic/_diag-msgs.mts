import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
const msgs = await prisma.message.findMany({
  where: { session: { sessionId: 'fh8uql' } },
  orderBy: { timestamp: 'desc' },
  take: 15,
  select: { remoteJid: true, fromMe: true, content: true, timestamp: true, status: true },
});
for (const m of msgs) console.log(m.timestamp.toISOString(), '| fromMe=' + m.fromMe, '|', (m.content || '').slice(0, 80).replace(/\n/g, ' '));
await prisma.$disconnect();
