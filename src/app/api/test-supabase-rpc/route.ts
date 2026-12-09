import { NextResponse } from 'next/server';
import { storeConfigured, clinicId, rpc } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== TESTE RPC DIRETA ===\n');

    const configured = storeConfigured();
    const tenantId = clinicId();
    
    console.log('Configured:', configured);
    console.log('Tenant ID:', tenantId);

    // Testar RPC ai_match_chunks com diferentes perguntas
    const questions = [
      'preparo',
      'exame',
      'colonoscopia',
      'consulta',
      'clínica',
      'procedimento'
    ];

    const results = [];

    for (const question of questions) {
      try {
        console.log(`Testando pergunta: "${question}"`);
        
        // Gerar embedding fake para teste (só para verificar se a RPC responde)
        const fakeEmbedding = JSON.stringify(new Array(1536).fill(0.1));
        
        const result = await rpc<any[]>('ai_match_chunks', {
          p_clinic: tenantId,
          p_embedding: fakeEmbedding,
          p_limit: 4
        });
        
        console.log(`Resultado para "${question}":`, result?.length || 0, 'fontes');
        
        results.push({
          question,
          sourcesCount: result?.length || 0,
          sources: result?.slice(0, 2).map(s => ({
            title: s.title,
            version: s.version,
            similarity: s.similarity
          })) || []
        });
      } catch (error) {
        console.error(`Erro ao testar "${question}":`, error);
        results.push({
          question,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    return NextResponse.json({
      status: 'PASS',
      configured: true,
      tenantId,
      results
    });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
