const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function checkFullFlow() {
  const sessionId = 'fh8uql';

  console.log('=== INVESTIGAÇÃO COMPLETA DO FLUXO ===\n');

  const session = await prisma.session.findUnique({
    where: { sessionId },
    include: {
      botConfig: true
    }
  });

  if (!session) {
    console.log('❌ Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  console.log('--- SESSÃO ---');
  console.log(`ID: ${session.id}`);
  console.log(`Session ID: ${session.sessionId}`);
  console.log(`Status: ${session.status}`);
  console.log(`User ID: ${session.userId}`);

  console.log('\n--- SESSION CONFIG ---');
  console.log(JSON.stringify(session.config, null, 2));

  console.log('\n--- BOT CONFIG ---');
  if (session.botConfig) {
    console.log(`Enabled: ${session.botConfig.enabled}`);
    console.log(`Auto Reply Mode: ${session.botConfig.autoReplyMode}`);
    console.log(`Welcome Message: ${session.botConfig.welcomeMessage ? 'PRESENTE' : 'AUSENTE'}`);
  } else {
    console.log('BotConfig: NÃO EXISTE');
  }

  console.log('\n--- VERIFICAÇÃO DE CONDIÇÕES ---');
  
  // Verificar LLM_ENABLED (do .env)
  const fs = require('fs');
  const path = require('path');
  const envPath = path.join(__dirname, '..', '.env');
  const content = fs.readFileSync(envPath, 'utf8');
  const lines = content.split('\n');
  
  let llmEnabled = false;
  let openaiKey = false;
  let openaiModel = false;
  let testMode = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed === '') continue;
    
    if (trimmed.startsWith('LLM_ENABLED=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      llmEnabled = value === 'true';
    } else if (trimmed.startsWith('OPENAI_API_KEY=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      openaiKey = value.length > 0;
    } else if (trimmed.startsWith('OPENAI_MODEL=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      openaiModel = value.length > 0;
    } else if (trimmed.startsWith('WA_AKG_TEST_MODE=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      testMode = value === 'true';
    }
  }

  console.log(`LLM_ENABLED: ${llmEnabled ? 'true' : 'false'}`);
  console.log(`OPENAI_API_KEY: ${openaiKey ? 'PRESENTE' : 'AUSENTE'}`);
  console.log(`OPENAI_MODEL: ${openaiModel ? 'PRESENTE' : 'AUSENTE'}`);
  console.log(`WA_AKG_TEST_MODE: ${testMode ? 'true' : 'false'}`);

  console.log('\n--- CONDIÇÕES whatsappAiEnabled() ---');
  const statusConfigured = llmEnabled && openaiKey && openaiModel;
  console.log(`status.configured: ${statusConfigured ? 'true' : 'false'}`);
  console.log(`NODE_ENV !== "production": ${process.env.NODE_ENV !== 'production' ? 'true' : 'false'}`);
  console.log(`WHATSAPP_AI_ENABLED === "true": false (não definido)`);
  console.log(`session config aiWhatsapp.enabled: ${session.config?.aiWhatsapp?.enabled ? 'true' : 'false'}`);
  console.log(`session config aiWhatsapp.testOnly: ${session.config?.aiWhatsapp?.testOnly ? 'true' : 'false'}`);

  console.log('\n--- CONDIÇÕES welcome() ---');
  console.log(`!controlledWhatsAppTest: true (testMode = ${testMode})`);
  console.log(`!isolated: true (WA_AKG_ISOLATED_DEV_MODE não definido)`);
  console.log(`config.welcomeMessage: ${session.botConfig?.welcomeMessage ? 'PRESENTE' : 'AUSENTE'}`);
  console.log(`BotConfig.enabled: ${session.botConfig?.enabled ? 'true' : 'false'}`);
  
  // Verificar countMessages
  const msgCount = await prisma.message.count({
    where: {
      sessionId: session.id,
      fromMe: false
    }
  });
  console.log(`countMessages(session.id, remoteJid) === 1: ${msgCount === 1 ? 'true (primeira mensagem)' : `false (${msgCount} mensagens)`}`);

  console.log('\n--- DIAGNÓSTICO ---');
  if (!session.botConfig?.enabled) {
    console.log('❌ BotConfig.disabled → welcome() retorna null');
  } else if (!session.botConfig?.welcomeMessage) {
    console.log('❌ Welcome message ausente → welcome() retorna null');
  } else if (msgCount > 1) {
    console.log('⚠️  Não é a primeira mensagem → welcome() retorna null (idempotência)');
  } else {
    console.log('✓ Condições atendidas → welcome() deve retornar menu');
  }

  await prisma.$disconnect();
}

checkFullFlow().catch(console.error);
