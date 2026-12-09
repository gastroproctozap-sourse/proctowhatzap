const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function clearChatMessages() {
  console.log('=== LIMPAR MENSAGENS DO CHAT ===\n');

  const phoneNumber = '91981989492';
  const possibleJids = [
    `${phoneNumber}@s.whatsapp.net`,
    `55${phoneNumber}@s.whatsapp.net`,
    `+55${phoneNumber}@s.whatsapp.net`
  ];

  console.log(`Número: ${phoneNumber}`);
  console.log(`JIDs possíveis: ${possibleJids.join(', ')}\n`);

  try {
    let totalDeleted = 0;

    for (const remoteJid of possibleJids) {
      const count = await prisma.message.count({
        where: {
          remoteJid: remoteJid
        }
      });

      if (count > 0) {
        console.log(`JID: ${remoteJid} - ${count} mensagens`);

        const result = await prisma.message.deleteMany({
          where: {
            remoteJid: remoteJid
          }
        });

        console.log(`✓ ${result.count} mensagens deletadas`);
        totalDeleted += result.count;

        // Limpar attendance
        const attendanceCount = await prisma.conversationAttendance.count({
          where: {
            remoteJid: remoteJid
          }
        });

        if (attendanceCount > 0) {
          await prisma.conversationAttendance.deleteMany({
            where: {
              remoteJid: remoteJid
            }
          });
          console.log(`✓ ${attendanceCount} registros de attendance deletados`);
        }
      }
    }

    if (totalDeleted === 0) {
      console.log('Nenhuma mensagem encontrada em nenhum formato');
    } else {
      console.log(`\n✓ Total: ${totalDeleted} mensagens deletadas`);
      console.log('\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev');
      console.log('⚠️  Envie uma nova mensagem pelo WhatsApp');
    }

  } catch (error) {
    console.error('\n✗ Erro:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

clearChatMessages();
