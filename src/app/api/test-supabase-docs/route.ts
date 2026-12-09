import { NextResponse } from 'next/server';
import { storeConfigured, clinicId, store } from '@/lib/supabase/store';

export async function GET() {
  try {
    console.log('=== TESTE DETALHADO SUPABASE ===\n');

    const configured = storeConfigured();
    const tenantId = clinicId();
    
    console.log('Configured:', configured);
    console.log('Tenant ID:', tenantId);

    // Consultar documentos diretamente
    const scope = `clinic_id=eq.${tenantId}`;
    const documents = await store<any[]>('ai_documents?' + scope);
    
    console.log('Documentos encontrados:', documents.length);
    
    const docSummary = documents.map(d => ({
      id: d.id,
      title: d.title,
      version: d.version,
      active: d.active,
      published_at: d.published_at
    }));

    // Consultar chunks
    const chunks = await store<any[]>('ai_chunks?' + scope);
    console.log('Chunks encontrados:', chunks.length);

    // Consultar knowledge_base
    const kb = await store<any[]>('knowledge_base?' + scope);
    console.log('Knowledge base registros:', kb.length);

    const kbSummary = kb.map(k => ({
      id: k.id,
      title: k.title,
      source: k.source
    }));

    return NextResponse.json({
      status: 'PASS',
      configured: true,
      tenantId,
      documents: {
        count: documents.length,
        items: docSummary
      },
      chunks: {
        count: chunks.length
      },
      knowledgeBase: {
        count: kb.length,
        items: kbSummary
      }
    });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  }
}
