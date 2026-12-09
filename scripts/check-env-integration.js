const { execSync } = require('child_process');

function checkEnv() {
  console.log('=== VERIFICAR CONFIGURAÇÃO DO AMBIENTE ===\n');

  // Verificar variáveis de ambiente
  const envVars = [
    'SUPABASE_URL',
    'SUPABASE_SECRET_KEY',
    'CLINIC_TENANT_ID',
    'OPENAI_API_KEY',
    'OPENAI_MODEL',
    'DATABASE_URL',
  ];

  console.log('Variáveis de ambiente:');
  envVars.forEach(v => {
    const value = process.env[v];
    if (value) {
      const masked = v.includes('SECRET') || v.includes('KEY') || v.includes('PASSWORD') 
        ? value.substring(0, 10) + '...' 
        : value;
      console.log(`  ✓ ${v}: ${masked}`);
    } else {
      console.log(`  ✗ ${v}: não definida`);
    }
  });

  // Verificar SQL Server
  console.log('\nSQL Server:');
  try {
    execSync('powershell -Command "try { $conn = New-Object System.Data.SqlClient.SqlConnection; $conn.ConnectionString = \'Server=.\\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=2\'; $conn.Open(); $conn.Close(); Write-Host \'SQL Server: CONECTADO\' } catch { Write-Host \'SQL Server: NÃO CONECTADO\' }"', { stdio: 'pipe' });
  } catch (error) {
    console.log('  ✗ SQL Server: não conectado');
  }

  console.log('\nConclusão:');
  console.log('  - Supabase: necessário para RAG');
  console.log('  - SQL Server: necessário para exames/consultas/procedimentos');
  console.log('  - OpenAI: necessário para IA e embeddings');
}

checkEnv();
