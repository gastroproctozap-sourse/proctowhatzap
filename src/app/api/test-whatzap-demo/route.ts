import { NextResponse } from 'next/server';
import { storeConfigured, rpc } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== TESTAR TENANT whatzap-Demo ===\n');

    const configured = storeConfigured();
    
    if (!configured) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Supabase não configurado'
      }, { status: 503 });
    }

    const tenantId = 'whatzap-Demo';
    console.log('Testando tenant_id:', tenantId);

    // Testar com pergunta "preparo de exame"
    const fakeEmbedding = JSON.stringify(new Array(1536).fill(0.1));
    
    const result = await rpc<any[]>('ai_match_chunks', {
      p_clinic: tenantId,
      p_embedding: fakeEmbedding,
      p_limit: 4
    });
    
    console.log('Fontes encontradas:', result?.length || 0);
    
    if (result && result.length > 0) {
      return NextResponse.json({
        status: 'PASS',
        message: 'Tenant whatzap-Demo correto - fontes encontradas',
        correctTenantId: tenantId,
        sourcesCount: result.length,
        sources: result.map(s => ({
          title: s.title,
          version: s.version,
          similarity: s.similarity,
          contentPreview: s.content.substring(0, 150)
        }))
      });
    } else {
      return NextResponse.json({
        status: 'PARTIAL',
        message: 'Tenant whatzap-Demo testado mas 0 fontes encontradas',
        tenantId,
        sourcesCount: 0
      });
    }

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
