const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkTables() {
  console.log('=== VERIFICAR TABELAS DO BANCO ===\n');

  try {
    const tables = await prisma.$queryRaw`
      SELECT TABLE_NAME FROM information_schema.TABLES 
      WHERE TABLE_SCHEMA = DATABASE()
    `;
    console.log('Tabelas encontradas:');
    tables.forEach((t, i) => {
      console.log(`  ${i + 1}. ${t.TABLE_NAME}`);
    });

    const hasConversationAttendance = tables.some(t => t.TABLE_NAME.toLowerCase() === 'conversationattendance');
    console.log(`\nConversationAttendance existe: ${hasConversationAttendance ? 'SIM' : 'NÃO'}`);

    if (!hasConversationAttendance) {
      console.log('\n⚠️  A tabela ConversationAttendance não existe');
      console.log('   Isso faz attendanceBlocksAutomation falhar e retornar true (fail-safe)');
      console.log('   Isso bloqueia a IA completamente');
      console.log('\n   SOLUÇÃO: Executar migration para criar a tabela');
      console.log('   npx prisma migrate dev');
    }
  } catch (error) {
    console.log('Erro ao buscar tabelas:', error.message);
  }

  await prisma.$disconnect();
}

checkTables().catch(console.error);
