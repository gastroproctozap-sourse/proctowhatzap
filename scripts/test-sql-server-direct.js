const { clinicQuery } = require('../src/lib/clinic/demo');

async function testSQLServer() {
  console.log('=== TESTE SQL SERVER ===\n');

  try {
    console.log('Testando query "overview"...');
    const result = await clinicQuery({ action: 'overview' });
    
    console.log('SQL Server Response:');
    console.log(JSON.stringify(result, null, 2));
    
    if (result.error) {
      console.log('\n✗ SQL Server: FAIL -', result.error);
      process.exit(1);
    }
    
    console.log('\n✓ SQL Server: PASS');
    console.log('Banco conectado: WhatzapClinicDemo');
    
    if (result.professionals) {
      console.log(`Profissionais encontrados: ${result.professionals.length}`);
    }
    if (result.slots) {
      console.log(`Slots encontrados: ${result.slots.length}`);
    }
    
  } catch (error) {
    console.log('\n✗ SQL Server: FAIL');
    console.log('Error:', error.message);
    process.exit(1);
  }
}

testSQLServer();
