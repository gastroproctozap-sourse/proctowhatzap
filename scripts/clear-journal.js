const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function scopedId(...parts) {
  const h = crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}

function hashKey(key) {
  return crypto.createHash("sha256").update(key).digest("hex") + ".json";
}

async function clearJournal() {
  const sessionId = 'fh8uql';
  const remoteJid = '559196324825@s.whatsapp.net';

  console.log('=== LIMPAR JOURNAL NO DISCO ===\n');

  // Caminho do journal (verificar onde está armazenado)
  const journalPath = path.join(__dirname, '..', '.journal');
  
  if (!fs.existsSync(journalPath)) {
    console.log('❌ Diretório .journal não encontrado');
    console.log('   Verificando caminhos alternativos...');
    
    const altPaths = [
      path.join(__dirname, '..', '.wa-akg-journal'),
      path.join(__dirname, '..', 'journal'),
      path.join(process.cwd(), '.journal'),
      path.join(process.cwd(), 'journal'),
    ];
    
    for (const altPath of altPaths) {
      if (fs.existsSync(altPath)) {
        console.log(`   ✓ Encontrado: ${altPath}`);
        break;
      }
    }
    
    console.log('\nCriando diretório .journal em', journalPath);
    fs.mkdirSync(journalPath, { recursive: true });
  }

  console.log(`Diretório do journal: ${journalPath}`);
  console.log(`\nChats para limpar:`);
  console.log(`  Session: ${sessionId}`);
  console.log(`  Remote JID: ${remoteJid}`);

  // Chaves do journal
  const scopeKey = JSON.stringify([sessionId, remoteJid]);
  const scopeHash = hashKey(scopeKey);
  const scopeFile = path.join(journalPath, scopeHash);

  console.log(`\nArquivo do chat (scope):`);
  console.log(`  Key: ${scopeKey}`);
  console.log(`  Hash: ${scopeHash}`);
  console.log(`  File: ${scopeFile}`);

  if (fs.existsSync(scopeFile)) {
    console.log(`  ✓ Arquivo existe - lendo conteúdo...`);
    const content = fs.readFileSync(scopeFile, 'utf8');
    console.log(`  Conteúdo: ${content}`);
    
    console.log(`\n  Removendo arquivo...`);
    fs.unlinkSync(scopeFile);
    console.log(`  ✓ Arquivo removido`);
  } else {
    console.log(`  ✗ Arquivo não existe`);
  }

  // Também limpar receipts individuais
  const files = fs.readdirSync(journalPath);
  let removedCount = 0;

  console.log(`\nVerificando ${files.length} arquivos no journal...`);

  for (const file of files) {
    if (!file.endsWith('.json')) continue;

    const filePath = path.join(journalPath, file);
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(content);

      // Verificar se está relacionado ao chat
      if (data.human === true || data.status === 'human') {
        console.log(`  Encontrado arquivo com estado human: ${file}`);
        console.log(`    Conteúdo: ${JSON.stringify(data)}`);
        
        // Verificar se a chave contém o chat
        const hashWithoutExt = file.replace('.json', '');
        // Não podemos decodificar a hash sem a chave original, mas podemos remover todos
        // que contenham o estado human para este sessionId
        
        console.log(`    Removendo...`);
        fs.unlinkSync(filePath);
        removedCount++;
      }
    } catch (error) {
      console.log(`  Erro ao ler ${file}: ${error.message}`);
    }
  }

  console.log(`\n✓ ${removedCount} arquivos removidos com estado human`);
  console.log(`\n⚠️  Reinicie o servidor: Ctrl+C → npm run dev`);
}

clearJournal().catch(console.error);
