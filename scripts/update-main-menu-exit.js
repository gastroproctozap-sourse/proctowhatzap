// Adiciona a opção "5️⃣ Sair — encerrar o atendimento" ao welcomeMessage
// (menu inicial) do BotConfig da sessão informada — sem sobrescrever o
// texto existente. Uso: node scripts/update-main-menu-exit.js <sessionId>
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const EXIT_OPTION = '5️⃣ Sair — encerrar o atendimento';

async function main() {
  const sessionId = process.argv[2];
  if (!sessionId) {
    console.error('Uso: node scripts/update-main-menu-exit.js <sessionId>');
    process.exit(1);
  }

  const session = await prisma.session.findUnique({
    where: { sessionId },
    select: { id: true, name: true, botConfig: { select: { id: true, welcomeMessage: true } } },
  });
  if (!session) {
    console.error(`Sessão não encontrada: ${sessionId}`);
    await prisma.$disconnect();
    process.exit(1);
  }
  if (!session.botConfig?.welcomeMessage) {
    console.error('Sessão sem welcomeMessage configurado — nada a atualizar.');
    await prisma.$disconnect();
    process.exit(1);
  }

  const current = session.botConfig.welcomeMessage;
  if (current.includes('Sair') || current.includes('5️⃣')) {
    console.log('welcomeMessage já contém opção de saída — nada a fazer.');
    await prisma.$disconnect();
    return;
  }

  // Insere a opção antes da instrução final ("Digite o número...") ou no fim.
  const lines = current.split('\n');
  const instrIdx = lines.findIndex(l => /digite\s+(o\s+n[uú]mero|o\s+n[uú]mero da op)/i.test(l));
  const insertAt = instrIdx >= 0 ? instrIdx : lines.length;
  // Garante linha em branco antes da opção e depois dela.
  const before = lines.slice(0, insertAt);
  const after = lines.slice(insertAt);
  while (before.length && before[before.length - 1].trim() === '') before.pop();
  const updated = [...before, '', EXIT_OPTION, '', ...after].join('\n').replace(/\n{3,}/g, '\n\n');

  await prisma.botConfig.update({
    where: { id: session.botConfig.id },
    data: { welcomeMessage: updated },
  });

  console.log(`✓ Opção "Sair" adicionada ao menu inicial da sessão ${sessionId} (${session.name}).`);
  console.log('--- welcomeMessage atualizado ---');
  console.log(updated);
  await prisma.$disconnect();
}

main().catch(async e => { console.error(e); await prisma.$disconnect(); process.exit(1); });
