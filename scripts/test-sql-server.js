const { spawn } = require('child_process');
const path = require('path');

async function testSQLServer() {
  console.log('=== TESTE SQL SERVER ===\n');

  return new Promise((resolve, reject) => {
    // Use simpler query first
    const payload = JSON.stringify({ action: 'patients', q: '' });
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File',
      path.join(process.cwd(), 'scripts/clinic/query.ps1')
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let output = '';
    let errorOutput = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('SQL Server timeout (30s)'));
    }, 30000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { errorOutput += chunk; });

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      
      if (errorOutput) {
        console.log('SQL Server stderr:', errorOutput);
      }
      
      try {
        const result = JSON.parse(output.replace(/^\uFEFF/, ''));
        
        if (code !== 0 || result.error) {
          console.log('✗ SQL Server: FAIL');
          console.log('Error:', result.error || 'Código não zero');
          reject(result.error || 'Falha na conexão');
        } else {
          console.log('✓ SQL Server: PASS');
          console.log('Banco conectado: WhatzapClinicDemo');
          console.log('Query patients executada com sucesso');
          resolve(result);
        }
      } catch (error) {
        console.log('✗ SQL Server: FAIL');
        console.log('Parse error:', error.message);
        console.log('Output length:', output.length);
        console.log('Raw output (first 500 chars):', output.substring(0, 500));
        reject(error);
      }
    });

    child.stdin.end(payload);
  });
}

testSQLServer().catch(console.error);
