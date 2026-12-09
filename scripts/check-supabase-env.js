console.log('=== VERIFICAR SUPABASE ===\n');

const envVars = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'CLINIC_TENANT_ID'];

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

console.log('\nO projeto Supabase existe mas as variáveis não estão configuradas no .env');
console.log('Para configurar RAG, adicione ao .env:');
console.log('  SUPABASE_URL=https://your-project.supabase.co');
console.log('  SUPABASE_SECRET_KEY=your-service-role-key');
console.log('  CLINIC_TENANT_ID=your-tenant-id');
