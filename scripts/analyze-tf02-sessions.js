const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Analisando sessões TF-02 e seus vínculos\n');

  const tf02Sessions = ['demo-ai-tf02-whatsapp', 'demo-ai-tf02-whatsapp-fresh', 'demo-ai-tf02-whatsapp-fresh-2'];

  for (const sessionId of tf02Sessions) {
    console.log(`\n=== ${sessionId} ===`);

    const session = await prisma.session.findUnique({
      where: { sessionId },
      select: { id: true, name: true, status: true, userId: true, createdAt: true }
    });

    if (!session) {
      console.log('  ❌ Sessão não encontrada no banco');
      continue;
    }

    console.log(`  ✓ Sessão encontrada`);
    console.log(`    ID: ${session.id}`);
    console.log(`    Nome: ${session.name}`);
    console.log(`    Status: ${session.status}`);
    console.log(`    Criada em: ${session.createdAt}`);

    // Contar vínculos
    const authStateCount = await prisma.authState.count({ where: { sessionId } });
    const messagesCount = await prisma.message.count({ where: { sessionId: session.id } });
    const contactsCount = await prisma.contact.count({ where: { sessionId: session.id } });
    const groupsCount = await prisma.group.count({ where: { sessionId: session.id } });
    const attendanceCount = await prisma.conversationAttendance.count({ where: { sessionId: session.id } });
    const eventCount = await prisma.conversationEvent.count({ where: { sessionIdSnapshot: session.id } });

    console.log(`\n  Vínculos:`);
    console.log(`    AuthState: ${authStateCount} registros`);
    console.log(`    Mensagens: ${messagesCount}`);
    console.log(`    Contatos: ${contactsCount}`);
    console.log(`    Grupos: ${groupsCount}`);
    console.log(`    Attendance: ${attendanceCount}`);
    console.log(`    Eventos: ${eventCount}`);

    const hasData = authStateCount > 0 || messagesCount > 0 || contactsCount > 0 || groupsCount > 0 || attendanceCount > 0 || eventCount > 0;
    console.log(`\n  ${hasData ? '⚠️  Possui dados associados' : '✓ Sem dados associados (pode ser removida com segurança)'}`);
  }

  console.log('\n\n=== RESUMO ===');
  console.log('As sessões TF-02 podem ser removidas se:');
  console.log('1. Não tiverem dados associados (AuthState, mensagens, etc.)');
  console.log('2. O responsável aprovar a remoção');
  console.log('3. As sessões não estiverem mais em uso');
  console.log('\nPara remover, usar: DELETE FROM session WHERE sessionId IN (...)');
  console.log('Ou via dashboard: botão Delete em cada sessão');

  await prisma.$disconnect();
}

main().catch(console.error);
