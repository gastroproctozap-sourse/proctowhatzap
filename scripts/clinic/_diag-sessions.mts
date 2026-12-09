import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
const sessions = await prisma.session.findMany({ orderBy: { updatedAt: 'desc' }, select: { sessionId: true, name: true, status: true, updatedAt: true } });
for (const s of sessions) console.log(s.sessionId, '|', s.name, '|', s.status, '|', s.updatedAt);
const auth = await prisma.authState.groupBy({ by: ['sessionId'], _count: true });
console.log('authstate:', JSON.stringify(auth));
await prisma.$disconnect();
