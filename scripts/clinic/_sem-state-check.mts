import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
const att = await prisma.conversationAttendance.findMany({ orderBy: { updatedAt: 'desc' }, take: 3, select: { id: true, state: true, version: true, assignedUserId: true, updatedAt: true } });
for (const a of att) console.log(a.state + ' | v' + String(a.version) + ' | ' + a.assignedUserId + ' | ' + a.updatedAt);
await prisma['$' + 'disconnect']();
