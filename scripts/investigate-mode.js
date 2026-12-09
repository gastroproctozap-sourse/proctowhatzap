const fs = require('fs');
const path = require('path');

async function investigateEnvironment() {
  console.log('=== INVESTIGAÇÃO DO AMBIENTE ===\n');

  const envPath = path.join(__dirname, '..', '.env');
  const content = fs.readFileSync(envPath, 'utf8');
  const lines = content.split('\n');

  let waAkgTestMode = false;
  let tf02Enabled = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed === '') continue;
    
    if (trimmed.startsWith('WA_AKG_TEST_MODE=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      waAkgTestMode = value === 'true';
    } else if (trimmed.startsWith('WA_AKG_TF02_WHATSAPP_ENABLED=')) {
      const value = trimmed.split('=')[1].replace(/"/g, '');
      tf02Enabled = value === 'true';
    }
  }

  console.log('Variáveis do .env:');
  console.log(`  WA_AKG_TEST_MODE: ${waAkgTestMode ? 'true' : 'false (ou não definido)'}`);
  console.log(`  WA_AKG_TF02_WHATSAPP_ENABLED: ${tf02Enabled ? 'true' : 'false (ou não definido)'}`);

  console.log('\n--- ANÁLISE ---');
  console.log(`  isControlledTestMode(): ${waAkgTestMode ? 'true' : 'false'}`);
  console.log(`  isControlledWhatsAppTestMode(): ${waAkgTestMode && tf02Enabled ? 'true' : 'false'}`);
  
  console.log('\n--- FLUXO handlePersistedResponse ---');
  console.log('1. assertOperationalMode("whatsapp-ai-response", sessionId)');
  if (waAkgTestMode) {
    console.log('   → isControlledTestMode() = true');
    console.log('   → sessionId = fh8uql (não é TF-02)');
    console.log('   → isControlledWhatsAppTestSession(fh8uql) = false');
    console.log('   → "whatsapp-ai-response" está em controlledWhatsAppOperations? NÃO');
    console.log('   → CONDIÇÃO: !isControlledWhatsAppTestSession(sessionId) || !controlledWhatsAppOperations.has(operation)');
    console.log('   → RESULTADO: true && true = true');
    console.log('   → lança erro: CONTROLLED_TEST_MODE:whatsapp-ai-response');
    console.log('\n❌ ESTE É O BLOQUEIO!');
  } else {
    console.log('   → isControlledTestMode() = false');
    console.log('   → Não entra no if, continua normalmente');
    console.log('\n✓ Fluxo desbloqueado');
  }
}

investigateEnvironment().catch(console.error);
