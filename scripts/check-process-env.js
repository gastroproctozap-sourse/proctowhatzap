/**
 * Script para verificar o ambiente real carregado pelo processo
 * Verifica variáveis de ambiente do processo em execução
 */

console.log('=== VERIFICAÇÃO DO AMBIENTE REAL ===\n');

console.log('Variáveis de ambiente do processo:');
console.log(`  NODE_ENV: ${process.env.NODE_ENV || 'NÃO DEFINIDO'}`);
console.log(`  WA_AKG_TEST_MODE: ${process.env.WA_AKG_TEST_MODE || 'NÃO DEFINIDO'}`);
console.log(`  WA_AKG_TF02_WHATSAPP_ENABLED: ${process.env.WA_AKG_TF02_WHATSAPP_ENABLED || 'NÃO DEFINIDO'}`);
console.log(`  WA_AKG_ISOLATED_DEV_MODE: ${process.env.WA_AKG_ISOLATED_DEV_MODE || 'NÃO DEFINIDO'}`);
console.log(`  WA_AKG_SCHEDULER_ENABLED: ${process.env.WA_AKG_SCHEDULER_ENABLED || 'NÃO DEFINIDO'}`);
console.log(`  LLM_ENABLED: ${process.env.LLM_ENABLED || 'NÃO DEFINIDO'}`);
console.log(`  WHATSAPP_AI_ENABLED: ${process.env.WHATSAPP_AI_ENABLED || 'NÃO DEFINIDO'}`);
console.log(`  INTERNAL_AI_ENABLED: ${process.env.INTERNAL_AI_ENABLED || 'NÃO DEFINIDO'}`);
console.log(`  LLM_PROVIDER: ${process.env.LLM_PROVIDER || 'NÃO DEFINIDO'}`);
console.log(`  LLM_MODEL: ${process.env.LLM_MODEL || 'NÃO DEFINIDO'}`);
console.log(`  OPENAI_MODEL: ${process.env.OPENAI_MODEL || 'NÃO DEFINIDO'}`);
console.log(`  OPENAI_API_KEY: ${process.env.OPENAI_API_KEY ? 'PRESENTE (' + process.env.OPENAI_API_KEY.substring(0, 7) + '...)' : 'NÃO DEFINIDO'}`);
console.log(`  SUPABASE_URL: ${process.env.SUPABASE_URL || 'NÃO DEFINIDO'}`);
console.log(`  CLINIC_TENANT_ID: ${process.env.CLINIC_TENANT_ID || 'NÃO DEFINIDO'}`);

console.log('\n--- FLAGS DE MODO ---');
console.log(`  isControlledTestMode: ${process.env.WA_AKG_TEST_MODE === 'true' ? 'SIM' : 'NÃO'}`);
console.log(`  isIsolatedDevMode: ${process.env.WA_AKG_ISOLATED_DEV_MODE !== undefined && process.env.WA_AKG_ISOLATED_DEV_MODE !== 'false' ? 'SIM' : 'NÃO'}`);
console.log(`  isControlledWhatsAppTestMode: ${process.env.WA_AKG_TEST_MODE === 'true' && process.env.NODE_ENV !== 'production' && process.env.WA_AKG_TF02_WHATSAPP_ENABLED === 'true' ? 'SIM' : 'NÃO'}`);
