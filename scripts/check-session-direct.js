const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const sessionId = process.argv[2];

  if (!sessionId) {
    console.log('Listando todas as sessões:\n');
    const sessions = await prisma.session.findMany({
      select: { sessionId: true, name: true, status: true, userId: true },
      orderBy: { createdAt: 'desc' }
    });
    sessions.forEach(s => {
      console.log(`  - ${s.sessionId} (${s.name}) - Status: ${s.status} - Owner: ${s.userId}`);
    });
    await prisma.$disconnect();
    return;
  }

  console.log(`Verificando sessão: ${sessionId}\n`);

  const session = await prisma.session.findUnique({
    where: { sessionId },
    include: {
      botConfig: true,
      _count: {
        select: {
          messages: true,
          contacts: true,
          groups: true,
          autoReplies: true,
          scheduledMessages: true
        }
      }
    }
  });

  if (!session) {
    console.error(`❌ Sessão ${sessionId} não encontrada`);
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log('✓ Sessão encontrada');
  console.log(`  ID: ${session.id}`);
  console.log(`  Nome: ${session.name}`);
  console.log(`  Status: ${session.status}`);
  console.log(`  Proprietário: ${session.userId}`);
  console.log(`  Config:`, session.config);
  console.log(`  BotConfig:`, session.botConfig);
  console.log(`\nContadores:`);
  console.log(`  Mensagens: ${session._count.messages}`);
  console.log(`  Contatos: ${session._count.contacts}`);
  console.log(`  Grupos: ${session._count.groups}`);

  const authStateCount = await prisma.authState.count({ where: { sessionId } });
  console.log(`  AuthState: ${authStateCount} registros`);

  await prisma.$disconnect();
}

main().catch(console.error);
