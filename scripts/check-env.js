const fs = require('fs');
const path = require('path');

function checkEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  
  console.log('=== VERIFICAÇÃO DO ARQUIVO .ENV ===\n');
  console.log(`Caminho: ${envPath}`);
  console.log(`Existe: ${fs.existsSync(envPath) ? 'SIM' : 'NÃO'}`);
  
  if (!fs.existsSync(envPath)) {
    console.log('\n❌ Arquivo .env não encontrado');
    console.log('Crie o arquivo .env copiando .env.example e configurando as variáveis.');
    return;
  }

  const stats = fs.statSync(envPath);
  console.log(`Tamanho: ${stats.size} bytes`);
  console.log(`Modificado em: ${stats.mtime}`);

  const content = fs.readFileSync(envPath, 'utf-8');
  const lines = content.split('\n');
  
  console.log('\nLinhas que contém OPENAI ou LLM:');
  lines.forEach((line, index) => {
    if (line.includes('OPENAI') || line.includes('LLM')) {
      // Ocultar valor da chave
      const maskedLine = line.replace(/=([^&\s]+)/, (match, value) => {
        if (line.includes('KEY') || line.includes('SECRET')) {
          return '=***OCULTO***';
        }
        return '=' + value;
      });
      console.log(`  Linha ${index + 1}: ${maskedLine}`);
    }
  });

  if (!content.includes('OPENAI_API_KEY') || content.includes('OPENAI_API_KEY=""')) {
    console.log('\n⚠️  OPENAI_API_KEY não está configurada ou está vazia');
  }

  if (!content.includes('LLM_ENABLED=true')) {
    console.log('\n⚠️  LLM_ENABLED não está definido como true');
  }

  if (!content.includes('OPENAI_MODEL') || content.includes('OPENAI_MODEL=""')) {
    console.log('\n⚠️  OPENAI_MODEL não está configurado ou está vazio');
  }
}

checkEnvFile();
