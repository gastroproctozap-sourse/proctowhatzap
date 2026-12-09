const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkAttendance() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== VERIFICAR ATTENDANCE ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Sessão: ${session.sessionId}`);
  console.log(`User ID: ${session.userId}`);
  console.log(`Remote JID: ${remoteJid}`);

  // Verificar se há tabela de attendance
  try {
    const attendance = await prisma.$queryRaw`
      SELECT * FROM Attendance 
      WHERE sessionExternalId = ${sessionId} 
      AND remoteJid = ${remoteJid}
    `;
    console.log('\nAttendance encontrado:', attendance);
  } catch (error) {
    console.log('\nErro ao buscar attendance:', error.message);
    
    // Tentar com nome de tabela diferente
    try {
      const attendance = await prisma.$queryRaw`
        SELECT * FROM attendance 
        WHERE sessionExternalId = ${sessionId} 
        AND remoteJid = ${remoteJid}
      `;
      console.log('\nAttendance encontrado (minúsculo):', attendance);
    } catch (error2) {
      console.log('\nErro ao buscar attendance (minúsculo):', error2.message);
    }
  }

  await prisma.$disconnect();
}

checkAttendance().catch(console.error);
