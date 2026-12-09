import { NextResponse } from 'next/server';
import { storeConfigured, clinicId, store } from '@/lib/supabase/store';
import { embed } from '@/lib/knowledge/rag';

export async function GET() {
  try {
    console.log('=== DIAGNÓSTICO RAG COMPLETO ===\n');

    const configured = storeConfigured();
    const tenantId = clinicId();
    
    console.log('Configured:', configured);
    console.log('Tenant ID:', tenantId);

    // 1. Verificar se consegue gerar embedding
    console.log('\n1. Testando geração de embedding...');
    try {
      const embedding = await embed(['preparo de exame']);
      console.log('✓ Embedding gerado:', embedding.length, 'dimensões');
      console.log('  Primeiros 5 valores:', embedding[0].slice(0, 5));
    } catch (error) {
      console.log('✗ Erro ao gerar embedding:', error);
      return NextResponse.json({
        status: 'FAIL',
        step: 'embedding',
        error: error instanceof Error ? error.message : String(error)
      }, { status: 500 });
    }

    // 2. Testar RPC com embedding real
    console.log('\n2. Testando RPC com embedding real...');
    try {
      const embedding = await embed(['preparo de exame']);
      const embeddingJson = JSON.stringify(embedding[0]);
      
      console.log('  RPC call:', 'ai_match_chunks');
      console.log('  p_clinic:', tenantId);
      console.log('  p_embedding length:', embeddingJson.length);
      
      const result = await store<any[]>('rpc/ai_match_chunks', {
        method: 'POST',
        body: JSON.stringify({
          p_clinic: tenantId,
          p_embedding: embeddingJson,
          p_limit: 4
        })
      });
      
      console.log('✓ RPC executada');
      console.log('  Fontes retornadas:', result?.length || 0);
      
      if (result && result.length > 0) {
        console.log('  Primeira fonte:', result[0].title);
        return NextResponse.json({
          status: 'PASS',
          message: 'RAG funcionando corretamente',
          tenantId,
          sourcesCount: result.length,
          sources: result.map(s => ({
            title: s.title,
            version: s.version,
            similarity: s.similarity,
            contentPreview: s.content.substring(0, 150)
          }))
        });
      } else {
        console.log('  ⚠ RPC retornou array vazio');
        return NextResponse.json({
          status: 'PARTIAL',
          message: 'RPC executada mas retornou 0 fontes',
          tenantId,
          step: 'rpc_empty',
          suggestion: 'Verificar no Supabase: 1) clinic_id dos chunks 2) active=true 3) embeddings gerados 4) similaridade mínima 0.35'
        });
      }
    } catch (error) {
      console.log('✗ Erro na RPC:', error);
      return NextResponse.json({
        status: 'FAIL',
        step: 'rpc',
        error: error instanceof Error ? error.message : String(error)
      }, { status: 500 });
    }

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
