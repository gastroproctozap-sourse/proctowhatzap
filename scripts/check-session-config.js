const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkSessionConfig() {
  const sessionId = 'fh8uql';

  console.log('=== VERIFICAÇÃO DA SESSÃO FH8UQL ===\n');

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

  console.log('ID:', session.id);
  console.log('Session ID:', session.sessionId);
  console.log('Nome:', session.name);
  console.log('Status:', session.status);
  console.log('\n--- CONFIG (session.config) ---');
  console.log(JSON.stringify(session.config, null, 2));

  if (session.botConfig) {
    console.log('\n--- BOT CONFIG ---');
    console.log('ID:', session.botConfig.id);
    console.log('Enabled:', session.botConfig.enabled);
    console.log('Bot Mode:', session.botConfig.botMode);
    console.log('Auto Reply Mode:', session.botConfig.autoReplyMode);
    console.log('Welcome Message:', session.botConfig.welcomeMessage ? 'PRESENTE' : 'AUSENTE');
    if (session.botConfig.welcomeMessage) {
      console.log('--- CONTEÚDO DO WELCOME MESSAGE ---');
      console.log(session.botConfig.welcomeMessage);
    }
  } else {
    console.log('\n❌ BotConfig não encontrado');
  }

  await prisma.$disconnect();
}

checkSessionConfig().catch(console.error);
