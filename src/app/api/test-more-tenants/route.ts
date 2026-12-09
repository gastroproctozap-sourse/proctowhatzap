import { NextResponse } from 'next/server';
import { storeConfigured, rpc } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== TESTAR MAIS TENANT IDs ===\n');

    const configured = storeConfigured();
    
    if (!configured) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Supabase não configurado'
      }, { status: 503 });
    }

    // Mais variantes possíveis
    const possibleTenants = [
      'whatzap-Demo',
      'whatzap_demo',
      'WhatzapDemo',
      'WHATZAP_DEMO',
      'whatzap-atendimento',
      'whatzap_atendimento',
      'proctogastro',
      'clinic-demo',
      'demo-clinic'
    ];

    const fakeEmbedding = JSON.stringify(new Array(1536).fill(0.1));
    const results = [];

    for (const tenantId of possibleTenants) {
      try {
        console.log(`Testando tenant_id: "${tenantId}"`);
        
        const result = await rpc<any[]>('ai_match_chunks', {
          p_clinic: tenantId,
          p_embedding: fakeEmbedding,
          p_limit: 1
        });
        
        console.log(`Resultado:`, result?.length || 0, 'fontes');
        
        results.push({
          tenantId,
          sourcesCount: result?.length || 0,
          success: true
        });
        
        if (result && result.length > 0) {
          return NextResponse.json({
            status: 'PASS',
            message: `Tenant correto encontrado: ${tenantId}`,
            correctTenantId: tenantId,
            sourcesCount: result.length,
            testedTenants: results
          });
        }
      } catch (error) {
        console.error(`Erro ao testar "${tenantId}":`, error);
        results.push({
          tenantId,
          error: error instanceof Error ? error.message : String(error),
          success: false
        });
      }
    }

    return NextResponse.json({
      status: 'PARTIAL',
      message: 'Nenhum tenant_id testado retornou fontes',
      currentTenantId: process.env.CLINIC_TENANT_ID,
      testedTenants: results,
      suggestion: 'Verifique no Supabase Dashboard: 1) Qual clinic_id está em ai_documents/ai_chunks 2) Se os chunks têm embeddings gerados 3) Se a RPC ai_match_chunks está funcionando corretamente'
    }, { status: 200 });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
