const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function resetChatState() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== RESETAR ESTADO DO CHAT ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log(`Sessão: ${session.sessionId}`);
  console.log(`Chat: ${remoteJid}`);
  console.log(`Chat está marcado como human: true`);
  console.log(`Isso bloqueia a IA de responder`);
  console.log('\nResetando estado do chat...\n');

  // Limpar o estado human do chat no journal
  // O journal é armazenado no banco como JSON no campo metadata ou em uma tabela separada
  // Precisamos verificar como o journal é implementado

  // Por enquanto, vamos verificar se há uma tabela de journal
  try {
    const journalTable = await prisma.$queryRaw`
      SELECT TABLE_NAME FROM information_schema.TABLES 
      WHERE TABLE_SCHEMA = DATABASE() 
      AND TABLE_NAME LIKE '%journal%'
    `;
    console.log('Tabelas de journal encontradas:', journalTable);
  } catch (error) {
    console.log('Erro ao buscar tabelas de journal:', error.message);
  }

  // Alternativa: limpar mensagens antigas com status human
  const messages = await prisma.message.updateMany({
    where: {
      sessionId: session.id,
      remoteJid: remoteJid,
      status: 'human'
    },
    data: {
      status: 'PENDING'
    }
  });

  console.log(`\n✓ ${messages.count} mensagens resetadas de 'human' para 'PENDING'`);

  // Nota: O estado human no journal (in-memory) só será resetado quando o servidor reiniciar
  // Precisamos reiniciar o servidor para limpar o estado em memória

  console.log('\n⚠️  O estado em memória do journal (human: true) só será resetado ao reiniciar o servidor');
  console.log('⚠️  Reinicie o servidor: Ctrl+C → npm run dev');

  await prisma.$disconnect();
}

resetChatState().catch(console.error);
