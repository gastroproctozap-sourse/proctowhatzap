const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const sessionId = 'fh8uql';

  console.log(`Configurando menu Proctogastro para sessão: ${sessionId}\n`);

  const session = await prisma.session.findUnique({
    where: { sessionId },
    select: { id: true, botConfig: true }
  });

  if (!session) {
    console.error('Sessão não encontrada');
    await prisma.$disconnect();
    process.exit(1);
  }

  const menuMessage = `Olá! Seja bem-vindo(a) à Proctogastro! 💙

Clínica especializada em Cirurgia, Gastroenterologia, Proctologia, Oncologia e Obesidade.

Para encaminharmos seu atendimento, escolha uma opção:

1️⃣ Exames — agendamento, preparo e dúvidas

2️⃣ Consultas — novas consultas e retornos

3️⃣ Procedimentos — cirurgias e procedimentos

4️⃣ Outros assuntos — financeiro, localização, horários e atendente

Digite o número da opção desejada.`;

  if (session.botConfig) {
    const updated = await prisma.botConfig.update({
      where: { id: session.botConfig.id },
      data: { welcomeMessage: menuMessage }
    });
    console.log('✓ BotConfig atualizado com menu Proctogastro');
  } else {
    const created = await prisma.botConfig.create({
      data: {
        sessionId: session.id,
        welcomeMessage: menuMessage,
        enabled: true,
        botMode: 'OWNER',
        autoReplyMode: 'ALL'
      }
    });
    console.log('✓ BotConfig criado com menu Proctogastro');
  }

  console.log('\nMenu configurado:');
  console.log(menuMessage);

  await prisma.$disconnect();
}

main().catch(console.error);
