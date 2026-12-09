const fs = require('fs');
const path = require('path');

function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.log('⚠️  Arquivo .env não encontrado em:', envPath);
    return {};
  }

  const buffer = fs.readFileSync(envPath);
  let content = buffer.toString('utf8');
  
  // Remove BOM if present
  if (content.charCodeAt(0) === 0xFEFF || content.charCodeAt(0) === 0xFFFE) {
    content = content.slice(1);
  }

  const env = {};

  // Find first non-comment line to skip the header
  const lines = content.split('\n');
  let headerFound = false;

  lines.forEach(line => {
    const trimmed = line.trim();
    
    // Skip header comment block
    if (!headerFound && trimmed.startsWith('#')) {
      return;
    }
    
    headerFound = true;
    
    // Skip comments and empty lines
    if (trimmed.startsWith('#') || trimmed === '') return;
    
    const match = line.match(/^([^=#]+)=(.*)$/);
    if (match) {
      const key = match[1].trim();
      let value = match[2].trim();
      // Remove quotes if present
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      env[key] = value;
    }
  });

  return env;
}

async function testOpenAIConnection() {
  console.log('=== DIAGNÓSTICO OPENAI ===\n');

  const env = loadEnv();

  console.log('Variáveis de ambiente (do .env):');
  console.log(`  LLM_ENABLED: ${env.LLM_ENABLED || 'NÃO DEFINIDO'}`);
  console.log(`  OPENAI_API_KEY: ${env.OPENAI_API_KEY ? 'PRESENTE (' + env.OPENAI_API_KEY.substring(0, 7) + '...)' : 'NÃO DEFINIDO'}`);
  console.log(`  OPENAI_MODEL: ${env.OPENAI_MODEL || 'NÃO DEFINIDO'}`);
  console.log(`  LLM_MODEL: ${env.LLM_MODEL || 'NÃO DEFINIDO'}`);
  console.log(`  LLM_PROVIDER: ${env.LLM_PROVIDER || 'NÃO DEFINIDO'}`);
  console.log(`  NODE_ENV: ${env.NODE_ENV || 'NÃO DEFINIDO'}`);

  if (!env.OPENAI_API_KEY) {
    console.log('\n❌ ERRO: OPENAI_API_KEY não está definida no .env');
    console.log('\n--- RESULTADO ---');
    console.log('API OpenAI: FAIL');
    console.log('Modelo utilizado: N/A');
    console.log('Código HTTP: N/A');
    console.log('Causa do erro: OPENAI_API_KEY não definida');
    console.log('Correção necessária: Adicionar OPENAI_API_KEY ao .env');
    console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    process.exit(1);
  }

  if (!env.OPENAI_MODEL && !env.LLM_MODEL) {
    console.log('\n❌ ERRO: OPENAI_MODEL não está definido no .env');
    console.log('\n--- RESULTADO ---');
    console.log('API OpenAI: FAIL');
    console.log('Modelo utilizado: N/A');
    console.log('Código HTTP: N/A');
    console.log('Causa do erro: OPENAI_MODEL não definido');
    console.log('Correção necessária: Adicionar OPENAI_MODEL ao .env (ex: gpt-4o-mini)');
    console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    process.exit(1);
  }

  const openaiModel = env.OPENAI_MODEL || env.LLM_MODEL;

  console.log('\n--- TESTE DE CHAMADA À API OPENAI ---\n');

  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: openaiModel,
        input: 'Olá',
        instructions: 'Responda apenas com "OK" para confirmar que a conexão está funcionando.',
        max_output_tokens: 10,
        store: false
      })
    });

    const statusCode = response.status;
    const statusText = response.statusText;

    console.log(`Código HTTP: ${statusCode} ${statusText}`);

    if (statusCode === 200) {
      console.log('✅ SUCESSO: API OpenAI respondeu corretamente');
      const data = await response.json();
      const output = data.output?.[0]?.content?.[0]?.text || 'Sem resposta';
      console.log(`Resposta: ${output}`);
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: PASS');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Nenhuma - conexão funcionando');
      console.log('Correção necessária: Nenhuma');
      console.log('Estado da integração no WA-AKG: Deve ser investigado por que relata indisponível');
    } else if (statusCode === 401) {
      console.log('❌ ERRO: Chave API inválida ou expirada (401 Unauthorized)');
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: FAIL');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Chave API inválida ou expirada');
      console.log('Correção necessária: Verificar OPENAI_API_KEY no .env');
      console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    } else if (statusCode === 403) {
      console.log('❌ ERRO: Falta de permissões (403 Forbidden)');
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: FAIL');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Chave API não tem permissão para este modelo');
      console.log('Correção necessária: Verificar permissões da chave API no painel OpenAI');
      console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    } else if (statusCode === 429) {
      console.log('❌ ERRO: Limite de créditos/cota excedido (429 Too Many Requests)');
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: FAIL');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Limite de taxa ou falta de créditos');
      console.log('Correção necessária: Verificar créditos e limites no painel OpenAI');
      console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    } else if (statusCode === 404) {
      console.log('❌ ERRO: Modelo indisponível (404 Not Found)');
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: FAIL');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Modelo não existe ou não está disponível para esta chave');
      console.log('Correção necessária: Verificar OPENAI_MODEL e usar modelo válido (gpt-4o, gpt-4o-mini, gpt-3.5-turbo)');
      console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    } else {
      const errorText = await response.text();
      console.log(`❌ ERRO: HTTP ${statusCode}`);
      console.log(`Detalhes: ${errorText.substring(0, 200)}`);
      console.log('\n--- RESULTADO ---');
      console.log('API OpenAI: FAIL');
      console.log(`Modelo utilizado: ${openaiModel}`);
      console.log(`Código HTTP: ${statusCode}`);
      console.log('Causa do erro: Erro genérico da API');
      console.log('Correção necessária: Investigar detalhes do erro');
      console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
    }

  } catch (error) {
    console.log('❌ ERRO DE REDE OU FALHA INTERNA');
    console.log(`Detalhes: ${error instanceof Error ? error.message : String(error)}`);
    console.log('\n--- RESULTADO ---');
    console.log('API OpenAI: FAIL');
    console.log(`Modelo utilizado: ${openaiModel}`);
    console.log(`Código HTTP: N/A (erro de rede)`);
    console.log('Causa do erro: Erro de rede ou falha na aplicação');
    console.log('Correção necessária: Verificar conexão de rede e código da aplicação');
    console.log('Estado da integração no WA-AKG: Não funcionará até corrigir');
  }
}

testOpenAIConnection().catch(console.error);
