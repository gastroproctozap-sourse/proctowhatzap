const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const sessionId = process.argv[2];

  if (!sessionId) {
    console.error('Erro: sessionId é obrigatório');
    console.log('Uso: node scripts/fix-session-ai.js <sessionId>');
    process.exit(1);
  }

  console.log(`Corrigindo configuração IA para sessão: ${sessionId}\n`);

  const session = await prisma.session.findUnique({
    where: { sessionId },
    select: { id: true, config: true }
  });

  if (!session) {
    console.error(`❌ Sessão ${sessionId} não encontrada`);
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log('Configuração atual:', session.config);

  // Corrigir para permitir IA operacional
  const updated = await prisma.session.update({
    where: { sessionId },
    data: {
      config: {
        ...session.config,
        aiWhatsapp: {
          enabled: true,
          testOnly: false,  // Importante: false permite sessão operacional
          allowedJids: [],  // Vazio = todos os contatos podem interagir
          humanChats: []
        }
      }
    }
  });

  console.log('\n✓ Configuração atualizada');
  console.log('Nova configuração:', updated.config);
  console.log('\nAgora a sessão pode usar IA em modo operacional.');

  await prisma.$disconnect();
}

main().catch(console.error);
