const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function checkBotConfig() {
  console.log('=== VERIFICAR CONFIGURAÇÃO DO BOT ===\n');

  try {
    // Buscar a sessão fh8uql
    const session = await prisma.session.findFirst({
      where: {
        sessionId: 'fh8uql'
      },
      include: {
        botConfig: true
      }
    });

    if (!session) {
      console.log('✗ Sessão fh8uql não encontrada');
      return;
    }

    console.log('Sessão encontrada:');
    console.log(`  ID: ${session.id}`);
    console.log(`  Session ID: ${session.sessionId}`);
    console.log(`  Status: ${session.status}`);

    if (session.botConfig) {
      console.log('\nBotConfig:');
      console.log(`  ID: ${session.botConfig.id}`);
      console.log(`  Enabled: ${session.botConfig.enabled}`);
      console.log(`  Welcome Message: ${session.botConfig.welcomeMessage ? session.botConfig.welcomeMessage.substring(0, 100) + '...' : 'NULL'}`);
      console.log(`  AI Enabled: ${session.botConfig.aiEnabled}`);
    } else {
      console.log('\n✗ BotConfig não encontrado para esta sessão');
    }

    // Verificar se há mensagens recentes do número
    const phoneNumber = '91981989492';
    const possibleJids = [
      `${phoneNumber}@s.whatsapp.net`,
      `55${phoneNumber}@s.whatsapp.net`
    ];

    console.log('\n=== VERIFICAR MENSAGENS DO NÚMERO ===\n');

    for (const remoteJid of possibleJids) {
      const count = await prisma.message.count({
        where: {
          remoteJid: remoteJid
        }
      });

      if (count > 0) {
        console.log(`JID: ${remoteJid} - ${count} mensagens`);

        const lastMessage = await prisma.message.findFirst({
          where: {
            remoteJid: remoteJid
          },
          orderBy: {
            timestamp: 'desc'
          },
          take: 1
        });

        if (lastMessage) {
          console.log(`  Última mensagem: ${lastMessage.content?.substring(0, 50) || '(mídia)'}...`);
          console.log(`  Timestamp: ${lastMessage.timestamp}`);
          console.log(`  Direction: ${lastMessage.fromMe ? 'enviada' : 'recebida'}`);
        }
      }
    }

  } catch (error) {
    console.error('\n✗ Erro:', error);
  } finally {
    await prisma.$disconnect();
  }
}

checkBotConfig();
