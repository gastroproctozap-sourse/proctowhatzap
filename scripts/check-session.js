/**
 * Script para verificar o estado de uma sessão no banco de dados
 * Uso: node scripts/check-session.js <sessionId>
 */

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function checkSession(sessionId) {
  if (!sessionId) {
    console.error('Erro: sessionId é obrigatório');
    console.log('Uso: node scripts/check-session.js <sessionId>');
    process.exit(1);
  }

  try {
    console.log(`Verificando sessão: ${sessionId}\n`);

    const session = await prisma.session.findUnique({
      where: { sessionId },
      include: {
        botConfig: true,
        _count: {
          select: {
            messages: true,
            contacts: true,
            groups: true,
            autoReplies: true,
            scheduledMessages: true
          }
        }
      }
    });

    if (!session) {
      console.error(`❌ Sessão ${sessionId} não encontrada no banco de dados`);
      process.exit(1);
    }

    console.log('✓ Sessão encontrada');
    console.log(`  ID: ${session.id}`);
    console.log(`  Nome: ${session.name}`);
    console.log(`  Status: ${session.status}`);
    console.log(`  Proprietário (userId): ${session.userId}`);
    console.log(`  Config: ${JSON.stringify(session.config, null, 2)}`);
    console.log(`  BotConfig: ${session.botConfig ? JSON.stringify(session.botConfig, null, 2) : 'null'}`);
    console.log(`  Criado em: ${session.createdAt}`);
    console.log(`  Atualizado em: ${session.updatedAt}`);
    console.log(`\nContadores:`);
    console.log(`  Mensagens: ${session._count.messages}`);
    console.log(`  Contatos: ${session._count.contacts}`);
    console.log(`  Grupos: ${session._count.groups}`);
    console.log(`  Auto-replies: ${session._count.autoReplies}`);
    console.log(`  Mensagens agendadas: ${session._count.scheduledMessages}`);

    // Verificar AuthState
    const authStateCount = await prisma.authState.count({
      where: { sessionId }
    });
    console.log(`\nAuthState: ${authStateCount} registros (${authStateCount > 0 ? '✓ tem credenciais' : 'sem credenciais - precisa conectar'})`);

    // Verificar se está em memória (simulado - não podemos verificar instância em execução deste script)
    console.log(`\nEstado da sessão: ${session.status}`);
    if (session.status === 'CONNECTED') {
      console.log('  ⚠️  Status CONNECTED no banco, mas instância pode não estar em memória se o servidor reiniciou');
    } else if (session.status === 'STOPPED') {
      console.log('  ✓ Sessão parada - pode ser iniciada pelo dashboard');
    } else if (session.status === 'DISCONNECTED') {
      console.log('  ⚠️  Desconectada - pode precisar reconexão');
    }

  } catch (error) {
    console.error('Erro ao verificar sessão:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

const sessionId = process.argv[2];

if (!sessionId) {
  console.log('Listando todas as sessões:\n');
  const sessions = await prisma.session.findMany({
    select: { sessionId: true, name: true, status: true, userId: true },
    orderBy: { createdAt: 'desc' }
  });
  sessions.forEach(s => {
    console.log(`  - ${s.sessionId} (${s.name}) - Status: ${s.status} - Owner: ${s.userId}`);
  });
  console.log('\nUso: node scripts/check-session.js <sessionId>');
  await prisma.$disconnect();
  process.exit(0);
}

checkSession(sessionId);
