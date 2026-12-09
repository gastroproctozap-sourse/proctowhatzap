const fs = require('fs');
const path = require('path');

console.log('=== VERIFICAR ARQUIVOS .env ===\n');

const envFiles = ['.env', '.env.mysql-admin'];

envFiles.forEach(file => {
  const filePath = path.join(process.cwd(), file);
  if (fs.existsSync(filePath)) {
    console.log(`Arquivo: ${file}`);
    const content = fs.readFileSync(filePath, 'utf8');
    
    const supabaseVars = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'CLINIC_TENANT_ID'];
    const foundVars = [];
    
    supabaseVars.forEach(varName => {
      const regex = new RegExp(`^${varName}=`, 'm');
      if (regex.test(content)) {
        foundVars.push(varName);
      }
    });
    
    if (foundVars.length > 0) {
      console.log(`  ✓ Variáveis encontradas: ${foundVars.join(', ')}`);
    } else {
      console.log(`  ✗ Nenhuma variável Supabase encontrada`);
    }
    console.log('');
  } else {
    console.log(`Arquivo: ${file} - não existe\n`);
  }
});

// Carregar .env e verificar via process.env
require('dotenv').config({ path: path.join(process.cwd(), '.env') });

console.log('=== VARIÁVEIS NO process.env ===\n');

const supabaseVars = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'CLINIC_TENANT_ID'];
supabaseVars.forEach(varName => {
  const value = process.env[varName];
  if (value) {
    const masked = varName.includes('SECRET') || varName.includes('KEY') 
      ? value.substring(0, 15) + '...' 
      : value;
    console.log(`  ✓ ${varName}: configurada (${masked})`);
  } else {
    console.log(`  ✗ ${varName}: não definida`);
  }
});
