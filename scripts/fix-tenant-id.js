const fs = require('fs');
const path = require('path');

console.log('=== VERIFICAR CLINIC_TENANT_ID NO .env ===\n');

const envPath = path.join(process.cwd(), '.env');
const content = fs.readFileSync(envPath, 'utf8');

const tenantLine = content.split('\n').find(line => line.startsWith('CLINIC_TENANT_ID='));

if (tenantLine) {
  const value = tenantLine.split('=')[1].replace(/"/g, '').trim();
  console.log(`CLINIC_TENANT_ID atual: ${value}`);
  
  if (value === 'whatzap-demo') {
    console.log('✓ Tenant correto');
  } else {
    console.log('✗ Tenant incorreto - deveria ser "whatzap-demo"');
    console.log('\nCorrigindo...');
    
    const newContent = content.replace(
      /^CLINIC_TENANT_ID=.*$/m,
      'CLINIC_TENANT_ID="whatzap-demo"'
    );
    
    fs.writeFileSync(envPath, newContent, 'utf8');
    console.log('✓ Corrigido para "whatzap-demo"');
    console.log('\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev');
  }
} else {
  console.log('✗ CLINIC_TENANT_ID não encontrado no .env');
  console.log('\nAdicionando...');
  
  const newContent = content + '\nCLINIC_TENANT_ID="whatzap-demo"\n';
  fs.writeFileSync(envPath, newContent, 'utf8');
  console.log('✓ Adicionado CLINIC_TENANT_ID="whatzap-demo"');
  console.log('\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev');
}
