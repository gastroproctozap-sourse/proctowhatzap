const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkLatestMessages() {
  const sessionId = 'fh8uql';

  console.log('=== ÚLTIMAS MENSAGENS ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  const messages = await prisma.message.findMany({
    where: {
      sessionId: session.id
    },
    orderBy: {
      timestamp: 'desc'
    },
    take: 10
  });

  console.log(`Total de mensagens: ${messages.length} (últimas 10)\n`);

  messages.forEach((msg, i) => {
    const date = msg.timestamp instanceof Date ? msg.timestamp.toISOString() : msg.timestamp;
    const type = msg.fromMe ? 'ENVIADA' : 'RECEBIDA';
    const status = msg.status || 'PENDENTE';
    const content = msg.content ? msg.content.substring(0, 50) + (msg.content.length > 50 ? '...' : '') : '(mídia)';
    
    console.log(`${i + 1}. ${date} | ${type} | Status: ${status}`);
    console.log(`   De: ${msg.senderJid || msg.remoteJid}`);
    console.log(`   Conteúdo: ${content}\n`);
  });

  // Verificar mensagens enviadas recentemente
  const sentMessages = await prisma.message.findMany({
    where: {
      sessionId: session.id,
      fromMe: true
    },
    orderBy: {
      timestamp: 'desc'
    },
    take: 5
  });

  console.log(`\nÚltimas ${sentMessages.length} mensagens ENVIADAS:\n`);
  sentMessages.forEach((msg, i) => {
    const date = msg.timestamp instanceof Date ? msg.timestamp.toISOString() : msg.timestamp;
    const status = msg.status || 'PENDENTE';
    const content = msg.content ? msg.content.substring(0, 50) + (msg.content.length > 50 ? '...' : '') : '(mídia)';
    
    console.log(`${i + 1}. ${date} | Status: ${status}`);
    console.log(`   Conteúdo: ${content}\n`);
  });

  await prisma.$disconnect();
}

checkLatestMessages().catch(console.error);
