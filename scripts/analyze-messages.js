const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const sessionId = 'fh8uql';

  console.log(`Analisando mensagens da sessão: ${sessionId}\n`);

  const session = await prisma.session.findUnique({
    where: { sessionId },
    select: { id: true }
  });

  if (!session) {
    console.error('Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  // Últimas 10 mensagens
  const messages = await prisma.message.findMany({
    where: { sessionId: session.id },
    orderBy: { timestamp: 'desc' },
    take: 10
  });

  console.log(`Total de mensagens: ${await prisma.message.count({ where: { sessionId: session.id } })}`);
  console.log(`\nÚltimas 10 mensagens:`);

  messages.forEach((m, i) => {
    console.log(`\n${10 - i}. ${m.timestamp} | ${m.fromMe ? 'ENVIADA' : 'RECEBIDA'} | ${m.direction} | Status: ${m.status}`);
    console.log(`   De: ${m.senderJid}`);
    console.log(`   Para: ${m.remoteJid}`);
    console.log(`   Conteúdo: ${m.content ? m.content.substring(0, 50) + '...' : '(mídia)'}`);
  });

  // Contar mensagens recebidas vs enviadas
  const received = await prisma.message.count({
    where: { sessionId: session.id, fromMe: false }
  });
  const sent = await prisma.message.count({
    where: { sessionId: session.id, fromMe: true }
  });

  console.log(`\n\nEstatísticas:`);
  console.log(`  Recebidas: ${received}`);
  console.log(`  Enviadas: ${sent}`);
  console.log(`  Ratio: ${sent > 0 ? (received / sent).toFixed(2) : 'N/A'}`);

  await prisma.$disconnect();
}

main().catch(console.error);
