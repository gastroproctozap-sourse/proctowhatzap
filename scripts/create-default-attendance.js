const { PrismaClient } = require('@prisma/client');
const crypto = require('crypto');

const prisma = new PrismaClient();

async function createDefaultAttendance() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== CRIAR ATTENDANCE PADRÃO ===\n');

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

  // Criar hash do JID
  const jidHash = crypto.createHash('sha256').update(remoteJid).digest();

  // Verificar se já existe
  const existing = await prisma.conversationAttendance.findFirst({
    where: {
      sessionId: session.id,
      remoteJid: remoteJid
    }
  });

  if (existing) {
    console.log(`\nAttendance já existe: ${existing.id}`);
    console.log(`Estado: ${existing.state}`);
    
    if (existing.state !== 'AUTOMATED') {
      console.log(`Atualizando para AUTOMATED...`);
      await prisma.conversationAttendance.update({
        where: { id: existing.id },
        data: { state: 'AUTOMATED' }
      });
      console.log(`✓ Atualizado`);
    }
  } else {
    console.log(`\nCriando novo attendance em estado AUTOMATED...`);
    await prisma.conversationAttendance.create({
      data: {
        sessionId: session.id,
        remoteJid: remoteJid,
        jidHash: jidHash,
        state: 'AUTOMATED'
      }
    });
    console.log(`✓ Criado`);
  }

  console.log(`\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev`);

  await prisma.$disconnect();
}

createDefaultAttendance().catch(console.error);
