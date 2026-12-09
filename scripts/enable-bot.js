const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function enableBot() {
  const sessionId = 'fh8uql';

  console.log('=== HABILITAR BOT PARA SESSÃO FH8UQL ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId },
    include: {
      botConfig: true
    }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  if (!session.botConfig) {
    console.log('❌ BotConfig não encontrado');
    await prisma.$disconnect();
    process.exit(1);
  }

  const updated = await prisma.botConfig.update({
    where: { id: session.botConfig.id },
    data: { enabled: true }
  });

  console.log('✓ BotConfig habilitado');
  console.log('  Enabled:', updated.enabled);
  console.log('  Welcome Message:', updated.welcomeMessage ? 'PRESENTE' : 'AUSENTE');

  await prisma.$disconnect();
}

enableBot().catch(console.error);
