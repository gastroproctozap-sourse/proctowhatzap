import { NextResponse } from 'next/server';
import { storeConfigured, clinicId } from '@/lib/supabase/store';
import { retrieveKnowledge } from '@/lib/knowledge/rag';

export async function GET() {
  try {
    console.log('=== TESTE SUPABASE ===\n');

    // Verificar configuração
    const configured = storeConfigured();
    console.log('storeConfigured():', configured);

    if (!configured) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Supabase não configurado',
        details: 'Verifique: SUPABASE_URL, SUPABASE_SECRET_KEY, CLINIC_TENANT_ID'
      }, { status: 503 });
    }

    // Verificar clinicId
    const tenantId = clinicId();
    console.log('CLINIC_TENANT_ID:', tenantId);

    // Testar RPC ai_match_chunks
    const question = 'preparo de exame';
    console.log('Pergunta de teste:', question);
    
    const sources = await retrieveKnowledge(question);
    console.log('Fontes encontradas:', sources.length);

    const sourcesSummary = sources.map(s => ({
      title: s.title,
      version: s.version,
      similarity: s.similarity,
      contentPreview: s.content.substring(0, 100)
    }));

    return NextResponse.json({
      status: 'PASS',
      configured: true,
      tenantId,
      question,
      sourcesCount: sources.length,
      sources: sourcesSummary
    });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
