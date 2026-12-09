const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkConversationAttendance() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== VERIFICAR CONVERSATION ATTENDANCE ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Sessão: ${session.sessionId}`);
  console.log(`Session ID (DB): ${session.id}`);
  console.log(`Remote JID: ${remoteJid}`);

  // Verificar ConversationAttendance
  const attendances = await prisma.conversationAttendance.findMany({
    where: {
      sessionId: session.id,
      remoteJid: remoteJid
    }
  });

  console.log(`\nConversationAttendances encontrados: ${attendances.length}`);
  attendances.forEach((att, i) => {
    console.log(`\n${i + 1}. ID: ${att.id}`);
    console.log(`   State: ${att.state}`);
    console.log(`   Assigned To: ${att.assignedTo}`);
    console.log(`   Started At: ${att.startedAt}`);
    console.log(`   Ended At: ${att.endedAt}`);
  });

  // Se houver attendance ativo, desativar
  if (attendances.length > 0) {
    const activeAttendance = attendances.find(a => !a.endedAt);
    if (activeAttendance) {
      console.log(`\n⚠️  Attendance ativo encontrado (${activeAttendance.id})`);
      console.log(`   Estado: ${activeAttendance.state}`);
      console.log(`   Isso bloqueia a IA`);
      
      console.log(`\nEncerrando attendance...`);
      await prisma.conversationAttendance.update({
        where: { id: activeAttendance.id },
        data: {
          endedAt: new Date(),
          state: 'AUTOMATED'
        }
      });
      console.log(`✓ Attendance encerrado`);
    }
  } else {
    console.log(`\n✓ Nenhum attendance encontrado para este chat`);
  }

  await prisma.$disconnect();
}

checkConversationAttendance().catch(console.error);
