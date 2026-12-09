const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function clearChatMessages() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== LIMPAR MENSAGENS DO CHAT ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Sessão: ${session.sessionId}`);
  console.log(`Chat: ${remoteJid}`);
  console.log(`\nIsso simulará uma "primeira mensagem" para o menu aparecer`);

  const messages = await prisma.message.findMany({
    where: {
      sessionId: session.id,
      remoteJid: remoteJid
    }
  });

  console.log(`\nEncontradas ${messages.length} mensagens neste chat`);

  if (messages.length > 0) {
    console.log(`\nDeletando ${messages.length} mensagens...`);
    await prisma.message.deleteMany({
      where: {
        sessionId: session.id,
        remoteJid: remoteJid
      }
    });
    console.log(`✓ ${messages.length} mensagens deletadas`);
  } else {
    console.log(`\n✓ Nenhuma mensagem encontrada`);
  }

  console.log(`\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev`);
  console.log(`⚠️  Envie uma nova mensagem pelo WhatsApp`);
  console.log(`⚠️  O menu Proctogastro deve aparecer`);

  await prisma.$disconnect();
}

clearChatMessages().catch(console.error);
