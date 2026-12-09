import { NextResponse } from 'next/server';
import { storeConfigured, store } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== LISTAR TENANT IDs ===\n');

    const configured = storeConfigured();
    
    if (!configured) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Supabase não configurado'
      }, { status: 503 });
    }

    // Tentar listar documentos sem filtro de clinic_id
    // Isso pode falhar se a chave não tiver permissão
    try {
      const documents = await store<any[]>('ai_documents?select=clinic_id,title,active&limit=10');
      
      console.log('Documentos (sem filtro):', documents.length);
      
      const uniqueTenants = new Set(documents.map(d => d.clinic_id));
      
      return NextResponse.json({
        status: 'PASS',
        method: 'direct_query',
        documentsCount: documents.length,
        uniqueTenants: Array.from(uniqueTenants),
        sampleDocuments: documents.map(d => ({
          clinic_id: d.clinic_id,
          title: d.title,
          active: d.active
        }))
      });
    } catch (error) {
      console.log('Consulta direta falhou, tentando RPC alternativa');
      
      // Se a consulta direta falhar, a chave tem permissões limitadas
      // Vamos informar que precisa verificar o tenant_id correto
      return NextResponse.json({
        status: 'PARTIAL',
        error: 'Chave Supabase tem permissões limitadas. Não é possível listar todos os tenants.',
        message: 'Verifique no Supabase Dashboard qual clinic_id está nos documentos existentes.',
        currentTenantId: process.env.CLINIC_TENANT_ID
      }, { status: 200 });
    }

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
