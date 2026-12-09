const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function checkRecentMessages() {
  console.log('=== VERIFICAR MENSAGENS RECENTES ===\n');

  try {
    // Verificar todas as mensagens das últimas 24 horas
    const yesterday = new Date();
    yesterday.setHours(yesterday.getHours() - 24);

    const messages = await prisma.message.findMany({
      where: {
        timestamp: {
          gte: yesterday
        }
      },
      orderBy: {
        timestamp: 'desc'
      },
      take: 20,
      select: {
        id: true,
        remoteJid: true,
        content: true,
        fromMe: true,
        timestamp: true,
        status: true
      }
    });

    console.log(`Encontradas ${messages.length} mensagens nas últimas 24 horas\n`);

    messages.forEach((msg, i) => {
      const content = msg.content ? msg.content.substring(0, 50) : '(mídia)';
      console.log(`${i + 1}. ${msg.remoteJid}`);
      console.log(`   ${msg.fromMe ? '📤 ENVIADA' : '📥 RECEBIDA'}: ${content}...`);
      console.log(`   Timestamp: ${msg.timestamp}`);
      console.log(`   Status: ${msg.status}`);
      console.log('');
    });

    // Verificar especificamente mensagens do número de teste
    const phoneNumber = '91981989492';
    const possibleJids = [
      `${phoneNumber}@s.whatsapp.net`,
      `55${phoneNumber}@s.whatsapp.net`
    ];

    console.log('=== MENSAGENS DO NÚMERO DE TESTE ===\n');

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
          take: 5
        });

        lastMessage.forEach((msg, i) => {
          const content = msg.content ? msg.content.substring(0, 50) : '(mídia)';
          console.log(`  ${i + 1}. ${msg.fromMe ? '📤' : '📥'}: ${content}... (${msg.timestamp})`);
        });
      }
    }

  } catch (error) {
    console.error('\n✗ Erro:', error);
  } finally {
    await prisma.$disconnect();
  }
}

checkRecentMessages();
