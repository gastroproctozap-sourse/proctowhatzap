// Importar do projeto para usar o mesmo contexto
const { storeConfigured, clinicId, store, rpc } = require('../src/lib/supabase/store');
const { retrieveKnowledge, selectRelevantKnowledge } = require('../src/lib/knowledge/rag');

async function testSupabase() {
  console.log('=== TESTE SUPABASE ===\n');

  // Verificar configuração
  console.log('1. Verificar configuração:');
  const configured = storeConfigured();
  console.log(`   storeConfigured(): ${configured}`);

  if (!configured) {
    console.log('   ✗ Supabase não configurado');
    console.log('   Verifique: SUPABASE_URL, SUPABASE_SECRET_KEY, CLINIC_TENANT_ID');
    process.exit(1);
  }

  console.log('   ✓ Supabase configurado');

  // Verificar clinicId
  console.log('\n2. Verificar CLINIC_TENANT_ID:');
  try {
    const tenantId = clinicId();
    console.log(`   ✓ CLINIC_TENANT_ID: ${tenantId}`);
  } catch (error) {
    console.log(`   ✗ Erro: ${error.message}`);
    process.exit(1);
  }

  // Testar RPC ai_match_chunks
  console.log('\n3. Testar RPC ai_match_chunks:');
  try {
    // Teste simples: buscar por "preparo"
    const question = 'preparo de exame';
    console.log(`   Pergunta de teste: "${question}"`);
    
    const sources = await retrieveKnowledge(question);
    console.log(`   ✓ RPC executada com sucesso`);
    console.log(`   Fontes encontradas: ${sources.length}`);
    
    if (sources.length > 0) {
      console.log('\n   Fontes recuperadas:');
      sources.forEach((source, i) => {
        console.log(`   ${i + 1}. ${source.title} (v${source.version})`);
        console.log(`      Similaridade: ${source.similarity.toFixed(4)}`);
        console.log(`      Conteúdo: ${source.content.substring(0, 100)}...`);
      });
    } else {
      console.log('   ⚠ Nenhuma fonte encontrada para a pergunta de teste');
    }
  } catch (error) {
    console.log(`   ✗ Erro ao executar RPC: ${error.message}`);
    process.exit(1);
  }

  console.log('\n=== SUPABASE: PASS ===');
}

testSupabase().catch(error => {
  console.error('\n=== SUPABASE: FAIL ===');
  console.error(error);
  process.exit(1);
});
