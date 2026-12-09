/**
 * Script para habilitar IA em uma sessão WhatsApp existente
 * Uso: node scripts/enable-ai-session.js <sessionId>
 *
 * Este script atualiza a configuração da sessão para habilitar o atendimento por IA
 * sem os requisitos de modo de teste ou Supabase.
 */

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function enableAiForSession(sessionId) {
  if (!sessionId) {
    console.error('Erro: sessionId é obrigatório');
    console.log('Uso: node scripts/enable-ai-session.js <sessionId>');
    process.exit(1);
  }

  try {
    console.log(`Habilitando IA para sessão: ${sessionId}`);

    // Verificar se a sessão existe
    const session = await prisma.session.findUnique({
      where: { sessionId },
      include: { botConfig: true }
    });

    if (!session) {
      console.error(`Erro: Sessão ${sessionId} não encontrada`);
      process.exit(1);
    }

    console.log('Configuração atual:', session.config);

    // Atualizar config para habilitar IA
    const updatedSession = await prisma.session.update({
      where: { sessionId },
      data: {
        config: {
          ...session.config,
          aiWhatsapp: {
            enabled: true,
            testOnly: false, // Importante: false permite sessões operacionais
            allowedJids: [], // Vazio = todos os contatos podem interagir com IA
            humanChats: [] // Vazio = nenhum chat está forçado em modo humano
          }
        }
      }
    });

    console.log('✓ Configuração atualizada com sucesso');
    console.log('Nova configuração:', updatedSession.config);
    console.log('\nPara testar:');
    console.log('1. Reinicie o servidor ou certifique-se de que a sessão está CONNECTED');
    console.log('2. Envie uma mensagem para a sessão pelo WhatsApp');
    console.log('3. A IA deve responder se LLM_ENABLED=true e OPENAI_API_KEY estiver configurado');

  } catch (error) {
    console.error('Erro ao habilitar IA:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

// Usar argumento de linha de comando ou listar sessões disponíveis
const sessionId = process.argv[2];

if (!sessionId) {
  console.log('Sessões disponíveis:');
  const sessions = await prisma.session.findMany({
    select: { sessionId: true, name: true, status: true }
  });
  sessions.forEach(s => {
    console.log(`  - ${s.sessionId} (${s.name}) - Status: ${s.status}`);
  });
  console.log('\nUso: node scripts/enable-ai-session.js <sessionId>');
  await prisma.$disconnect();
  process.exit(0);
}

enableAiForSession(sessionId);
