/**
 * Script para remover sessões TF-02 (apenas após aprovação do responsável)
 * Uso: node scripts/remove-tf02-sessions.js
 *
 * ⚠️  ATENÇÃO: Este script apaga permanentemente dados.
 * Execute apenas após aprovação explícita do responsável.
 */

const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  console.log('⚠️  ATENÇÃO: Este script apagará sessões TF-02 e seus dados.\n');
  console.log('Sessões que serão removidas:');
  console.log('  - demo-ai-tf02-whatsapp');
  console.log('  - demo-ai-tf02-whatsapp-fresh');
  console.log('  - demo-ai-tf02-whatsapp-fresh-2');
  console.log('\nPara confirmar, execute: node scripts/remove-tf02-sessions.js CONFIRM\n');
  console.log('Para cancelar, pressione Ctrl+C\n');

  if (process.argv[2] !== 'CONFIRM') {
    console.log('Operação cancelada. Execute com CONFIRM para prosseguir.');
    await prisma.$disconnect();
    process.exit(0);
  }

  console.log('\n⚠️  Procedendo com a remoção...\n');

  const tf02Sessions = ['demo-ai-tf02-whatsapp', 'demo-ai-tf02-whatsapp-fresh', 'demo-ai-tf02-whatsapp-fresh-2'];

  for (const sessionId of tf02Sessions) {
    console.log(`Removendo ${sessionId}...`);

    try {
      // Deletar cascata (Prisma lida com foreign keys)
      await prisma.session.delete({
        where: { sessionId }
      });
      console.log(`  ✓ ${sessionId} removida com todos os vínculos`);
    } catch (error) {
      console.error(`  ❌ Erro ao remover ${sessionId}:`, error.message);
    }
  }

  console.log('\n✓ Operação concluída');
  console.log('As sessões TF-02 foram removidas do banco de dados.');

  await prisma.$disconnect();
}

main().catch(console.error);
