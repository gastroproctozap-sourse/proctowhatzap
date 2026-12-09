import { NextResponse } from 'next/server';
import { storeConfigured, rpc } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== TESTAR DIFERENTES TENANT IDs ===\n');

    const configured = storeConfigured();
    
    if (!configured) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Supabase não configurado'
      }, { status: 503 });
    }

    // Tentar diferentes tenant_ids comuns
    const possibleTenants = [
      'whatzap',
      'whatzap_Atendimento',
      'whatzap-attendance',
      'proctogastro',
      'demo',
      'default'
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
        
        // Se encontrou fontes, podemos parar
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
      suggestion: 'Verifique no Supabase Dashboard qual clinic_id está nos documentos existentes e atualize CLINIC_TENANT_ID no .env'
    }, { status: 200 });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
