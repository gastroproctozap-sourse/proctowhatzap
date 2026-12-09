import { NextResponse } from 'next/server';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export async function GET() {
  try {
    console.log('=== VERIFICAR CONFIGURAÇÃO IA ===\n');

    // Verificar variáveis de ambiente
    const whatsAppAiEnabled = process.env.WHATSAPP_AI_ENABLED;
    const llmEnabled = process.env.LLM_ENABLED;
    const internalAiEnabled = process.env.INTERNAL_AI_ENABLED;

    console.log('Variáveis de ambiente:');
    console.log(`  WHATSAPP_AI_ENABLED: ${whatsAppAiEnabled}`);
    console.log(`  LLM_ENABLED: ${llmEnabled}`);
    console.log(`  INTERNAL_AI_ENABLED: ${internalAiEnabled}`);

    // Verificar BotConfig
    const session = await prisma.session.findFirst({
      where: {
        sessionId: 'fh8uql'
      },
      include: {
        botConfig: true
      }
    });

    if (!session) {
      return NextResponse.json({ 
        status: 'FAIL', 
        error: 'Sessão fh8uql não encontrada'
      }, { status: 404 });
    }

    const config = session.config as any;
    
    console.log('\nConfig da sessão:');
    console.log(`  BotConfig enabled: ${session.botConfig?.enabled}`);
    console.log(`  Welcome message: ${session.botConfig?.welcomeMessage ? 'SIM' : 'NÃO'}`);
    console.log(`  Config: ${JSON.stringify(config, null, 2)}`);

    return NextResponse.json({
      status: 'PASS',
      env: {
        WHATSAPP_AI_ENABLED: whatsAppAiEnabled,
        LLM_ENABLED: llmEnabled,
        INTERNAL_AI_ENABLED: internalAiEnabled
      },
      botConfig: {
        enabled: session.botConfig?.enabled,
        hasWelcomeMessage: !!session.botConfig?.welcomeMessage,
        welcomeMessagePreview: session.botConfig?.welcomeMessage?.substring(0, 100)
      },
      sessionConfig: config
    });

  } catch (error) {
    console.error('Erro:', error);
    return NextResponse.json({
      status: 'FAIL',
      error: error instanceof Error ? error.message : String(error)
    }, { status: 500 });
  } finally {
    await prisma.$disconnect();
  }
}
