[CmdletBinding()]
param(
  [switch]$DeployB2H,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'

$root = 'C:\whatzap'
$prismaRoot = Join-Path $root 'prisma'
$migrationsRoot = Join-Path $prismaRoot 'migrations'
$baselineName = '20261111154700_legacy_baseline'
$b2hName = '20261111154800_b2_h_attendance'
$baselineHash = '68A96078C1D06A4444749E257784A2ED7C4C0A3DB7B768B07B27C526E755D57E'
$b2hHash = '5135A4BD4E29B0B36BEEC0EE4BAE43712418959EF3645DDAF0D8DF6587CD2962'
$lockHash = '0F4CBFA4BAC3B634D4C728DCF2637C5F1D64882515BCD923AF1A8A6EBCF057DD'
$homologatedExportHash = '3EB90FE7758521BE43A3A436A655083F9D1CC2BB227AD4E1BB901F6BCC149754'
$baselinePath = Join-Path $migrationsRoot "$baselineName\migration.sql"
$b2hPath = Join-Path $migrationsRoot "$b2hName\migration.sql"
$lockPath = Join-Path $migrationsRoot 'migration_lock.toml'
$homologatedExport = Join-Path $env:LOCALAPPDATA 'WA-AKG\schema-only\baseline-review\wa_akg_homolog-estrutura-instalada.sql'
$mysql = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe'
$mysqldump = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$node = if ($nodeCommand) { $nodeCommand.Source } else { $null }
$prismaCli = Join-Path $root 'node_modules\prisma\build\index.js'
$legacyTables = @(
  'authstate','autoreply','botconfig','broadcastlog','broadcastrecipient',
  'chatlabel','contact','group','label','message','notification',
  'scheduledmessage','session','sessionaccess','story','systemconfig',
  'user','webhook','webhooklog'
)
$legacySql = ($legacyTables | ForEach-Object { "'$_'" }) -join ','
$script:work = $null
$script:mysqlLoginFile = $null
$script:lastDdlComparison = ''
$script:simulatedCalls = @{}
$originalLocation = Get-Location

function Get-LabMysqlArgs([string]$sql) {
  return @(
    '--no-defaults','--protocol=TCP',
    '--host=127.0.0.1','--port=3306','--connect-timeout=10',
    '--user=wa_akg_lab','--password','--database=wa_akg_homolog',
    '--batch','--raw','--skip-column-names','--execute',$sql
  )
}

function Get-LabMysqlDumpArgs([string[]]$tables) {
  return @(
    '--no-defaults','--protocol=TCP',
    '--host=127.0.0.1','--port=3306',
    '--user=wa_akg_lab','--password','--no-data','--skip-add-drop-table',
    '--no-tablespaces','--skip-triggers','--skip-comments','--skip-lock-tables',
    '--skip-add-locks','--skip-disable-keys','wa_akg_homolog'
  ) + $tables
}

function Invoke-WithMysqlLoginIsolation([scriptblock]$action) {
  if ([string]::IsNullOrWhiteSpace($script:mysqlLoginFile) -or
      (Test-Path -LiteralPath $script:mysqlLoginFile)) {
    throw 'MYSQL_TEST_LOGIN_FILE não está isolado em caminho inexistente; interromper.'
  }
  $processEnv = [Environment]::GetEnvironmentVariables('Process')
  $saved = @()
  foreach ($name in @('MYSQL_TEST_LOGIN_FILE','MYSQL_PWD')) {
    $saved += [pscustomobject]@{
      Name=$name; Present=$processEnv.Contains($name); Value=$processEnv[$name]
    }
  }
  try {
    [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$script:mysqlLoginFile,'Process')
    [Environment]::SetEnvironmentVariable('MYSQL_PWD',$null,'Process')
    return (& $action)
  } finally {
    foreach ($entry in $saved) {
      if ($entry.Present) {
        [Environment]::SetEnvironmentVariable($entry.Name,$entry.Value,'Process')
      } else {
        [Environment]::SetEnvironmentVariable($entry.Name,$null,'Process')
      }
      $entry.Value = $null
    }
    $saved = $null
  }
}

function Invoke-LabMysql([string]$sql) {
  return (Invoke-WithMysqlLoginIsolation {
    $argsMysql = Get-LabMysqlArgs $sql
    $rows = & $mysql @argsMysql 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Consulta somente leitura falhou/expirou; interromper.' }
    return $rows
  })
}

function Invoke-LabMysqlDump([string[]]$tables,[string]$outputPath) {
  $null = Invoke-WithMysqlLoginIsolation {
    $argsDump = Get-LabMysqlDumpArgs $tables
    $rows = & $mysqldump @argsDump 2>$null
    if ($LASTEXITCODE -ne 0 -or $rows.Count -eq 0) {
      throw 'Export schema-only falhou/expirou; interromper.'
    }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($outputPath, (($rows -join "`n") + "`n"), $utf8)
  }
}

function Assert-VersionedFiles {
  if (-not (Test-Path -LiteralPath $baselinePath) -or
      -not (Test-Path -LiteralPath $b2hPath) -or
      -not (Test-Path -LiteralPath $lockPath)) {
    throw 'Migration ou migration_lock.toml ausente; interromper.'
  }
  $folders = @(Get-ChildItem -LiteralPath $migrationsRoot -Directory | Select-Object -ExpandProperty Name | Sort-Object)
  if ($folders.Count -ne 2 -or
      ($folders -join '|') -cne (@($baselineName,$b2hName) -join '|')) {
    throw 'Esperadas somente as pastas baseline e B2-H; interromper.'
  }
  if ((Get-FileHash -LiteralPath $baselinePath -Algorithm SHA256).Hash -cne $baselineHash -or
      (Get-FileHash -LiteralPath $b2hPath -Algorithm SHA256).Hash -cne $b2hHash -or
      (Get-FileHash -LiteralPath $lockPath -Algorithm SHA256).Hash -cne $lockHash) {
    throw 'Hash de migration ou migration_lock.toml divergente; interromper.'
  }
  $lockText = [IO.File]::ReadAllText($lockPath).Trim()
  if ($lockText -cne 'provider = "mysql"') {
    throw 'Provider da migration_lock.toml divergente; interromper.'
  }
  foreach ($name in @($baselineName,$b2hName)) {
    if (-not (Test-Path -LiteralPath (Join-Path $migrationsRoot "$name\migration.sql"))) {
      throw 'migration.sql ausente; interromper.'
    }
  }
}

function Get-LabIdentity {
  $rows = @(Invoke-LabMysql 'SELECT DATABASE(), CURRENT_USER(), VERSION(), @@port;' |
    Where-Object { $_ -match '\S' })
  if ($rows.Count -ne 1) { throw 'Identidade do laboratório ausente/ambígua; interromper.' }
  $fields = $rows[0].ToString() -split "`t", 4
  if ($fields.Count -ne 4) { throw 'Identidade do laboratório incompleta; interromper.' }
  return @{
    Database = $fields[0]
    Account = $fields[1]
    Version = $fields[2]
    Port = $fields[3]
  }
}

function Assert-GrantSnapshot([string[]]$grants) {
  if ($grants.Count -eq 0) { throw 'Grants não verificáveis; interromper.' }
  $available = @{}
  foreach ($grant in $grants) {
    if ($grant -match '(?i)^GRANT\s+USAGE\s+ON\s+\*\.\*') { continue }
    if ($grant -match '(?i)WITH\s+GRANT\s+OPTION') {
      throw 'Grant option não permitido; interromper.'
    }
    if ($grant -notmatch '(?i)^GRANT\s+(.+?)\s+ON\s+`?wa_akg_homolog`?\.\*\s+TO\s+') {
      throw 'Grant fora do schema wa_akg_homolog; interromper.'
    }
    $privileges = $Matches[1].ToUpperInvariant().Split(',') | ForEach-Object { $_.Trim() }
    if (($privileges -contains 'ALL') -or ($privileges -contains 'ALL PRIVILEGES')) {
      foreach ($required in @('CREATE','ALTER','INDEX','REFERENCES','SELECT','INSERT','UPDATE','DELETE')) {
        $available[$required] = $true
      }
    } else {
      foreach ($privilege in $privileges) { $available[$privilege] = $true }
    }
  }
  foreach ($required in @('CREATE','ALTER','INDEX','REFERENCES','SELECT','INSERT','UPDATE','DELETE')) {
    if (-not $available.ContainsKey($required)) {
      throw "Privilégio necessário ausente: $required; interromper sem conceder grants."
    }
  }
  return $true
}

function Assert-LabGrants {
  $grants = @(Invoke-LabMysql 'SHOW GRANTS FOR CURRENT_USER();' |
    ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  return (Assert-GrantSnapshot $grants)
}

function Get-MigrationHistory {
  $sql = @'
SELECT migration_name, LOWER(checksum),
       IF(finished_at IS NOT NULL,1,0),
       IF(rolled_back_at IS NULL,1,0),
       applied_steps_count
FROM `wa_akg_homolog`.`_prisma_migrations`
ORDER BY migration_name;
'@
  $rows = @(Invoke-LabMysql $sql | Where-Object { $_ -match '\S' })
  $history = @()
  foreach ($row in $rows) {
    $fields = $row.ToString() -split "`t", 5
    if ($fields.Count -ne 5) { throw 'Linha de histórico Prisma incompleta; interromper.' }
    $history += @{
      Name = $fields[0]
      Checksum = $fields[1]
      Finished = ($fields[2] -eq '1')
      NotRolledBack = ($fields[3] -eq '1')
      Steps = [int]$fields[4]
    }
  }
  return ,$history
}

function Get-PreflightMetrics {
  $sql = @"
SELECT
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='sessionaccess' AND COLUMN_NAME='canHandle'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ('conversationattendance','conversationevent')),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME='_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ($legacySql) AND (ENGINE <> 'InnoDB' OR TABLE_COLLATION <> 'utf8mb4_unicode_ci')),
 (SELECT COUNT(DISTINCT TABLE_NAME) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND INDEX_NAME='PRIMARY' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM (SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND INDEX_NAME <> 'PRIMARY' AND NON_UNIQUE=0 AND TABLE_NAME IN ($legacySql)) AS u),
 (SELECT COUNT(*) FROM (SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND NON_UNIQUE=1 AND TABLE_NAME IN ($legacySql)) AS n),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='wa_akg_homolog' AND CONSTRAINT_TYPE='FOREIGN KEY' AND TABLE_NAME IN ($legacySql));
"@
  $rows = @(Invoke-LabMysql $sql | Where-Object { $_ -match '\S' })
  if ($rows.Count -ne 1) { throw 'Métricas pré-migration ausentes/ambíguas; interromper.' }
  $values = $rows[0].ToString() -split "`t"
  if ($values.Count -ne 11) { throw 'Métricas pré-migration incompletas; interromper.' }
  return @{
    TotalTables = [int]$values[0]
    LegacyTables = [int]$values[1]
    LegacyColumns = [int]$values[2]
    CanHandle = [int]$values[3]
    B2HTables = [int]$values[4]
    HistoryTables = [int]$values[5]
    EngineCollationMismatches = [int]$values[6]
    PrimaryTables = [int]$values[7]
    UniqueIndexes = [int]$values[8]
    NonUniqueIndexes = [int]$values[9]
    ForeignKeys = [int]$values[10]
  }
}

function Get-PostflightMetrics {
  $sql = @"
SELECT
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationattendance'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationevent'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME='_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationattendance'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationevent'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='sessionaccess' AND COLUMN_NAME='canHandle' AND DATA_TYPE='tinyint' AND COLUMN_TYPE='tinyint(1)' AND IS_NULLABLE='NO' AND COLUMN_DEFAULT='0' AND ORDINAL_POSITION=4),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationattendance' AND CONSTRAINT_TYPE='FOREIGN KEY'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='wa_akg_homolog' AND TABLE_NAME='conversationevent' AND CONSTRAINT_TYPE='FOREIGN KEY'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='sessionaccess' AND COLUMN_NAME='canHandle');
"@
  $rows = @(Invoke-LabMysql $sql | Where-Object { $_ -match '\S' })
  if ($rows.Count -ne 1) { throw 'Métricas pós-migration ausentes/ambíguas; interromper.' }
  $values = $rows[0].ToString() -split "`t"
  if ($values.Count -ne 12) { throw 'Métricas pós-migration incompletas; interromper.' }
  return @{
    TotalTables = [int]$values[0]
    LegacyTables = [int]$values[1]
    LegacyColumns = [int]$values[2]
    AttendanceTables = [int]$values[3]
    EventTables = [int]$values[4]
    HistoryTables = [int]$values[5]
    AttendanceColumns = [int]$values[6]
    EventColumns = [int]$values[7]
    CanHandleValid = [int]$values[8]
    AttendanceForeignKeys = [int]$values[9]
    EventForeignKeys = [int]$values[10]
    CanHandleCount = [int]$values[11]
  }
}

$script:ddlComparator = @'
const fs=require('fs');
const [mode,basePath,b2hPath,livePath]=process.argv.slice(2);
const base=fs.readFileSync(basePath,'utf8');
const b2h=fs.readFileSync(b2hPath,'utf8');
const live=fs.readFileSync(livePath,'utf8');
function fail(msg){throw Error(msg)}
function transformOutsideQuotes(s,transform){
  let out='',plain='',quote=null;
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(!quote){
      if(c==='`'||c==="'"||c==='"'){out+=transform(plain);plain='';quote=c;out+=c}
      else plain+=c;
      continue
    }
    out+=c;
    if(c==='\\'&&i+1<s.length){out+=s[++i];continue}
    if(c===quote){
      if(s[i+1]===quote){out+=s[++i];continue}
      quote=null
    }
  }
  return out+transform(plain)
}
function stripComments(s){
  let out='',quote=null;
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quote){
      out+=c;
      if(c==='\\'&&i+1<s.length){out+=s[++i];continue}
      if(c===quote){if(s[i+1]===quote){out+=s[++i];continue}quote=null}
      continue
    }
    if(c==='`'||c==="'"||c==='"'){quote=c;out+=c;continue}
    if(c==='/'&&s[i+1]==='*'){
      const end=s.indexOf('*/',i+2);
      if(end<0)fail('comment-incompleto');
      out+=' ';i=end+1;continue
    }
    if(c==='-'&&s[i+1]==='-'&&(i+2===s.length||/\s/.test(s[i+2]))){
      while(i<s.length&&s[i]!=='\n')i++;
      out+='\n';continue
    }
    out+=c
  }
  if(quote)fail('quote-incompleto');
  return out
}
function scanCreate(s,start){
  const open=s.indexOf('(',start);
  if(open<0)fail('CREATE TABLE sem corpo');
  let depth=0,quote=null,close=-1;
  for(let i=open;i<s.length;i++){
    const c=s[i];
    if(quote){
      if(c==='\\'){i++;continue}
      if(c===quote){if(s[i+1]===quote){i++;continue}quote=null}
      continue
    }
    if(c==='`'||c==="'"||c==='"'){quote=c;continue}
    if(c==='(')depth++;
    else if(c===')'&&--depth===0){close=i;break}
  }
  if(close<0)fail('DDL incompleto');
  let end=close+1;
  while(end<s.length&&s[end]!==';')end++;
  if(end>=s.length)fail('CREATE TABLE sem terminador');
  return {open,close,end}
}
function splitElements(body){
  const out=[];let start=0,depth=0,quote=null;
  for(let i=0;i<body.length;i++){
    const c=body[i];
    if(quote){
      if(c==='\\'){i++;continue}
      if(c===quote){if(body[i+1]===quote){i++;continue}quote=null}
      continue
    }
    if(c==='`'||c==="'"||c==='"'){quote=c;continue}
    if(c==='(')depth++;
    else if(c===')')depth--;
    else if(c===','&&depth===0){out.push(body.slice(start,i).trim());start=i+1}
  }
  out.push(body.slice(start).trim());
  return out
}
function parseTables(input,allowAlter){
  const s=stripComments(input),out=new Map(),spans=[];
  const re=/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`([^`]+)`\s*\(/ig;
  let m;
  while((m=re.exec(s))){
    const pos=scanCreate(s,m.index),name=m[1].toLowerCase();
    if(out.has(name))fail('duplicate-table:'+name);
    const raw=s.slice(m.index,pos.end+1);
    const body=raw.slice(pos.open-m.index+1,pos.close-m.index);
    out.set(name,{raw,parts:splitElements(body),normalized:norm(raw)});
    spans.push([m.index,pos.end+1]);
    re.lastIndex=pos.end+1
  }
  let residue='',last=0;
  for(const [a,b] of spans){residue+=s.slice(last,a)+' ';last=b}
  residue+=s.slice(last);
  const allowedDrops=new Set();
  residue=residue.replace(/\bDROP\s+TABLE\s+IF\s+EXISTS\s+`([^`]+)`\s*;/ig,(stmt,name)=>{
    const key=name.toLowerCase();
    if(!out.has(key)||allowedDrops.has(key))fail('unexpected-or-duplicate-drop:'+key);
    allowedDrops.add(key);
    return ' '
  });
  const alterations=[];
  residue=residue.replace(/\bALTER\s+TABLE\b[\s\S]*?;/ig,stmt=>{
    if(!allowAlter)fail('unexpected-ALTER');
    alterations.push(norm(stmt));
    return ' '
  });
  if(transformOutsideQuotes(residue,s=>s).replace(/[;\s]/g,'').length!==0)fail('unexpected-SQL-command');
  return {tables:out,alterations}
}
function norm(s){
  let n=transformOutsideQuotes(s,t=>t.toLowerCase());
  const tableDefault=n.match(/\bdefault\s+(?:character\s+set|charset)\s*=?([a-z0-9_]+)\s+collate\s*=?([a-z0-9_]+)/i);
  const charset=tableDefault&&tableDefault[1],collation=tableDefault&&tableDefault[2];
  const lines=n.split(/\r?\n/);
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(!/^\s*`[^`]+`\s+/.test(line))continue;
    const boolColumn=/^\s*`[^`]+`\s+(?:boolean|tinyint\(1\))(?=\s|\()/i.test(line);
    lines[i]=transformOutsideQuotes(line,part=>{
      let value=part;
      if(charset&&collation){
        value=value.replace(/\s+character\s+set\s+([a-z0-9_]+)\s+collate\s+([a-z0-9_]+)/ig,
          (all,cs,co)=>cs.toLowerCase()===charset&&co.toLowerCase()===collation?'':all);
        value=value.replace(/\s+collate\s+([a-z0-9_]+)/ig,
          (all,co)=>co.toLowerCase()===collation?'':all);
      }
      if(boolColumn)value=value.replace(/\bboolean\b/g,'tinyint(1)')
        .replace(/\bdefault\s+false\b/g,'default 0')
        .replace(/\bdefault\s+true\b/g,'default 1');
      return value
    });
    if(boolColumn)lines[i]=lines[i].replace(/\bdefault\s+'([01])'/ig,'default $1');
  }
  n=lines.join('\n');
  return transformOutsideQuotes(n,t=>t
    .replace(/\bdefault\s+character\s+set\b/g,'default charset')
    .replace(/\bboolean\b/g,'tinyint(1)')
    .replace(/\s+/g,' ')
    .replace(/\s*([(),=])\s*/g,'$1')).trim()
}
function addCanHandleAfterUserId(table){
  const match=table.raw.match(/^CREATE\s+TABLE\s+`[^`]+`\s*\(/i);
  if(!match)fail('sessionaccess-parse');
  const open=match[0].length-1,pos=scanCreate(table.raw,0),body=table.raw.slice(open+1,pos.close);
  const parts=splitElements(body),index=parts.findIndex(p=>/^\s*`userId`\s+/i.test(p));
  if(index<0||parts.filter(p=>/^\s*`userId`\s+/i.test(p)).length!==1)fail('sessionaccess-userId');
  parts.splice(index+1,0,'`canHandle` BOOLEAN NOT NULL DEFAULT FALSE');
  const altered=table.raw.slice(0,open+1)+'\n  '+parts.join(',\n  ')+'\n'+table.raw.slice(pos.close);
  return norm(altered)
}
function countDefinitions(table){
  const columns=table.parts.filter(p=>/^\s*`[^`]+`\s+/.test(p));
  const indexes=table.parts.filter(p=>/^\s*(?:PRIMARY\s+KEY|UNIQUE\s+KEY|KEY)\b/i.test(p));
  const fks=table.parts.filter(p=>/^\s*CONSTRAINT\b/i.test(p)&&/\bFOREIGN\s+KEY\b/i.test(p));
  return {columns:columns.length,indexes:indexes.length,fks:fks.length}
}
function checkMigrationShape(a,m){
  if(a.tables.size!==19||m.tables.size!==2)fail('migration-table-count');
  if(m.alterations.length!==1||
     m.alterations[0]!==norm('ALTER TABLE `sessionaccess` ADD COLUMN `canHandle` BOOLEAN NOT NULL DEFAULT FALSE AFTER `userId`;')){
    fail('migration-alter-shape')
  }
  const attendance=m.tables.get('conversationattendance'),event=m.tables.get('conversationevent');
  const ac=countDefinitions(attendance),ec=countDefinitions(event);
  if(ac.columns!==9||ac.indexes!==4||ac.fks!==2)fail('attendance-shape');
  if(ec.columns!==17||ec.indexes!==5||ec.fks!==0)fail('event-shape');
  const aSql=attendance.raw.toLowerCase(),eSql=event.raw.toLowerCase();
  if(!aSql.includes("`state` enum('automated', 'human_active') not null default 'automated'")||
     !aSql.includes('`version` bigint not null default 0')||
     !aSql.includes('on delete cascade on update cascade')||
     !aSql.includes('on delete set null on update cascade'))fail('attendance-default-or-fk-action');
  if(!eSql.includes('`occurredat` datetime(3) not null default current_timestamp(3)'))fail('event-default');
}
function failResult(msg){console.log('DDL_EQUIVALENT=NO '+msg);process.exit(1)}
try{
  const a=parseTables(base,false),m=parseTables(b2h,true),v=parseTables(live,false),diffs=[];
  checkMigrationShape(a,m);
  if(mode==='pre'){
    if(a.tables.size!==19||v.tables.size!==19)fail('table-count');
    for(const [name,table] of a.tables)
      if(!v.tables.has(name)||v.tables.get(name).normalized!==table.normalized)diffs.push(name);
    for(const name of v.tables.keys())if(!a.tables.has(name))diffs.push(name);
  }else if(mode==='post'){
    if(a.tables.size!==19||m.tables.size!==2||v.tables.size!==21)fail('table-count');
    const expectedNames=new Set([...a.tables.keys(),...m.tables.keys()]);
    for(const name of v.tables.keys())if(!expectedNames.has(name))diffs.push(name);
    for(const [name,table] of a.tables){
      if(!v.tables.has(name)){diffs.push(name);continue}
      const expected=name==='sessionaccess'?addCanHandleAfterUserId(table):table.normalized;
      if(v.tables.get(name).normalized!==expected)diffs.push(name)
    }
    for(const [name,table] of m.tables)
      if(!v.tables.has(name)||v.tables.get(name).normalized!==table.normalized)diffs.push(name);
  }else fail('unknown-mode');
  if(diffs.length)fail([...new Set(diffs)].join(','));
  console.log('DDL_EQUIVALENT=YES');
}catch(e){failResult(String(e.message||'parse-error'))}
'@

function Test-DdlEquivalence([ValidateSet('pre','post')][string]$mode,[string]$livePath) {
  $scriptPath = Join-Path $script:work 'ddl-compare.js'
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($scriptPath,$script:ddlComparator,$utf8)
  $output = & $node $scriptPath $mode $baselinePath $b2hPath $livePath 2>$null
  $script:lastDdlComparison = @($output) -join ''
  return ($LASTEXITCODE -eq 0 -and $script:lastDdlComparison -ceq 'DDL_EQUIVALENT=YES')
}

function Assert-LabIdentity {
  $identity = Get-LabIdentity
  if ($identity.Database -cne 'wa_akg_homolog' -or
      $identity.Account -cne 'wa_akg_lab@127.0.0.1' -or
      $identity.Version -notmatch '^8\.0\.32(?:-|$)' -or
      $identity.Port -cne '3306') {
    throw 'Identidade diferente de 127.0.0.1:3306/wa_akg_homolog/wa_akg_lab/MySQL 8.0.32; interromper.'
  }
  $null = Assert-LabGrants
  return $identity
}

function Assert-PreflightSnapshot([hashtable]$snapshot) {
  if ($snapshot.MigrationFolders.Count -ne 2 -or
      ($snapshot.MigrationFolders -join '|') -cne (@($baselineName,$b2hName) -join '|')) {
    throw 'Migrations ausentes ou adicionais; interromper.'
  }
  if ($snapshot.BaselineHash -cne $baselineHash -or $snapshot.B2HHash -cne $b2hHash -or
      $snapshot.LockHash -cne $lockHash -or $snapshot.LockProvider -cne 'mysql') {
    throw 'Integridade de migration ou lock divergente; interromper.'
  }
  if ($snapshot.Database -cne 'wa_akg_homolog' -or
      $snapshot.Account -cne 'wa_akg_lab@127.0.0.1' -or
      $snapshot.Version -notmatch '^8\.0\.32(?:-|$)' -or $snapshot.Port -cne '3306') {
    throw 'Identidade do laboratório divergente; interromper.'
  }
  if ($snapshot.GrantsValid -isnot [bool] -or $snapshot.GrantsValid -ne $true) {
    throw 'Grants fora do escopo ou insuficientes; interromper.'
  }
  if ($snapshot.History.Count -ne 1 -or
      $snapshot.History[0].Name -cne $baselineName -or
      $snapshot.History[0].Checksum -cne $baselineHash.ToLowerInvariant() -or
      $snapshot.History[0].Finished -ne $true -or
      $snapshot.History[0].NotRolledBack -ne $true -or
      $snapshot.History[0].Steps -ne 0) {
    throw 'Histórico Prisma ausente, falhado, incompleto ou desconhecido; interromper.'
  }
  $metrics = $snapshot.Metrics
  $expected = @{
    TotalTables=20; LegacyTables=19; LegacyColumns=187; CanHandle=0; B2HTables=0;
    HistoryTables=1; EngineCollationMismatches=0; PrimaryTables=19;
    UniqueIndexes=11; NonUniqueIndexes=20; ForeignKeys=17
  }
  foreach ($name in $expected.Keys) {
    if ($metrics[$name] -ne $expected[$name]) {
      throw "Precondição física divergente: $name; interromper."
    }
  }
  if ($snapshot.DdlEquivalent -isnot [bool] -or $snapshot.DdlEquivalent -ne $true) {
    throw 'DDL legado não corresponde integralmente ao baseline; interromper.'
  }
  return $true
}

function Assert-LabPreflight {
  Assert-VersionedFiles
  foreach ($path in @($mysql,$mysqldump,$node,$prismaCli)) {
    if ([string]::IsNullOrWhiteSpace($path) -or -not (Test-Path -LiteralPath $path)) {
      throw 'Ferramenta necessária ausente; interromper.'
    }
  }
  $identity = Assert-LabIdentity
  $metrics = Get-PreflightMetrics
  $history = Get-MigrationHistory
  $liveDdl = Join-Path $script:work 'pre-deploy-schema.sql'
  Invoke-LabMysqlDump -tables $legacyTables -outputPath $liveDdl
  if (-not (Test-DdlEquivalence -mode pre -livePath $liveDdl)) {
    throw 'Comparação integral do DDL legado divergiu; interromper.'
  }
  $snapshot = @{
    MigrationFolders = @(Get-ChildItem -LiteralPath $migrationsRoot -Directory | Select-Object -ExpandProperty Name | Sort-Object)
    BaselineHash = (Get-FileHash -LiteralPath $baselinePath -Algorithm SHA256).Hash
    B2HHash = (Get-FileHash -LiteralPath $b2hPath -Algorithm SHA256).Hash
    LockHash = (Get-FileHash -LiteralPath $lockPath -Algorithm SHA256).Hash
    LockProvider = ([IO.File]::ReadAllText($lockPath).Trim() -replace '^provider\s*=\s*"([^"]+)"$','$1')
    Database = $identity.Database
    Account = $identity.Account
    Version = $identity.Version
    Port = $identity.Port
    GrantsValid = $true
    History = $history
    Metrics = $metrics
    DdlEquivalent = $true
  }
  $preflightResult = Assert-PreflightSnapshot $snapshot
  if ($preflightResult -isnot [bool] -or $preflightResult -ne $true) {
    throw 'Preflight não retornou Boolean; interromper.'
  }
  return $true
}

function Assert-PostflightSnapshot([hashtable]$snapshot) {
  if ($snapshot.History.Count -ne 2) { throw 'Histórico final contém migrations ausentes ou adicionais; parar.' }
  $historyByName = @{}
  foreach ($row in $snapshot.History) {
    if ($historyByName.ContainsKey($row.Name)) { throw 'Migration duplicada no histórico; parar.' }
    $historyByName[$row.Name] = $row
  }
  foreach ($entry in @(
    @{Name=$baselineName;Checksum=$baselineHash.ToLowerInvariant()},
    @{Name=$b2hName;Checksum=$b2hHash.ToLowerInvariant()}
  )) {
    if (-not $historyByName.ContainsKey($entry.Name)) { throw 'Migration esperada ausente no histórico; parar.' }
    $row = $historyByName[$entry.Name]
    if ($row.Checksum -cne $entry.Checksum -or $row.Finished -ne $true -or
        $row.NotRolledBack -ne $true) {
      throw 'Histórico contém checksum divergente, falha ou estado incompleto; parar.'
    }
  }
  $metrics = $snapshot.Metrics
  $expected = @{
    TotalTables=22; LegacyTables=19; LegacyColumns=188; AttendanceTables=1;
    EventTables=1; HistoryTables=1; AttendanceColumns=9; EventColumns=17;
    CanHandleValid=1; AttendanceForeignKeys=2; EventForeignKeys=0; CanHandleCount=1
  }
  foreach ($name in $expected.Keys) {
    if ($metrics[$name] -ne $expected[$name]) {
      throw "Pós-verificação física divergente: $name; parar sem repetir deploy."
    }
  }
  if ($snapshot.DdlEquivalent -isnot [bool] -or $snapshot.DdlEquivalent -ne $true) {
    throw 'DDL pós-migration diverge das migrations versionadas; parar.'
  }
  return $true
}

function Assert-LabPostflight {
  Assert-VersionedFiles
  $null = Assert-LabIdentity
  $history = Get-MigrationHistory
  $metrics = Get-PostflightMetrics
  $tables = @($legacyTables | Where-Object { $_ -ne 'sessionaccess' }) + @('sessionaccess','conversationattendance','conversationevent')
  $liveDdl = Join-Path $script:work 'post-deploy-schema.sql'
  Invoke-LabMysqlDump -tables $tables -outputPath $liveDdl
  if (-not (Test-DdlEquivalence -mode post -livePath $liveDdl)) {
    throw 'DDL pós-migration diverge das migrations versionadas; parar.'
  }
  $snapshot = @{
    History = $history
    Metrics = $metrics
    DdlEquivalent = $true
  }
  $null = Assert-PostflightSnapshot $snapshot
  return $true
}

function Invoke-ReadOnlyObservation {
  try {
    $history = Get-MigrationHistory
    $metrics = Get-PostflightMetrics
    if ($history.Count -eq 2 -and $metrics.TotalTables -eq 22 -and
        $metrics.AttendanceTables -eq 1 -and $metrics.EventTables -eq 1) {
      'READ_ONLY_OBSERVATION=POST_DEPLOY_SHAPE_PRESENT; inspect checksums and DDL before any further action.'
    } else {
      $preMetrics = Get-PreflightMetrics
      if ($history.Count -eq 1 -and $preMetrics.TotalTables -eq 20 -and
          $preMetrics.B2HTables -eq 0 -and $preMetrics.CanHandle -eq 0) {
        'READ_ONLY_OBSERVATION=PRE_DEPLOY_SHAPE_PRESENT; no automatic retry.'
      } else {
        'READ_ONLY_OBSERVATION=PARTIAL_OR_DIVERGENT; stop and inspect manually.'
      }
    }
  } catch {
    'READ_ONLY_OBSERVATION=UNAVAILABLE; stop and inspect manually.'
  }
}

function Quote-ProcessArgument([string]$value) {
  if ($value.Contains('"')) { throw 'Argumento de processo inválido.' }
  return '"' + $value + '"'
}

function Stop-LabProcessTree([int]$rootProcessId,[Diagnostics.Process]$process) {
  $ids = @()
  try {
    $all = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId -ErrorAction Stop)
    $frontier = @($rootProcessId)
    while ($frontier.Count -gt 0) {
      $parent = [int]$frontier[0]
      if ($frontier.Count -eq 1) { $frontier = @() } else { $frontier = @($frontier[1..($frontier.Count-1)]) }
      foreach ($item in $all) {
        if ([int]$item.ParentProcessId -eq $parent -and $ids -notcontains [int]$item.ProcessId) {
          $ids += [int]$item.ProcessId
          $frontier += [int]$item.ProcessId
        }
      }
    }
  } catch {
    $ids = @()
  }
  for ($i=$ids.Count-1; $i -ge 0; $i--) {
    Stop-Process -Id $ids[$i] -Force -ErrorAction SilentlyContinue
  }
  if (-not $process.HasExited) { $process.Kill() }
  $null = $process.WaitForExit(15000)
}

function Invoke-PrismaProcess([string]$schemaPath,[string]$workingDirectory,[int]$timeoutSeconds=900) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $psi.Arguments = (Quote-ProcessArgument $prismaCli) + ' migrate deploy --schema ' +
    (Quote-ProcessArgument $schemaPath)
  $psi.WorkingDirectory = $workingDirectory
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $process = New-Object Diagnostics.Process
  $process.StartInfo = $psi
  $stdoutTask = $null
  $stderrTask = $null
  $stdoutText = $null
  $stderrText = $null
  try {
    if (-not $process.Start()) { throw 'Prisma não iniciou; resultado incerto.' }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit($timeoutSeconds * 1000)) {
      Stop-LabProcessTree -rootProcessId $process.Id -process $process
      throw 'Tempo limite do Prisma; resultado incerto e sem repetição.'
    }
    $process.WaitForExit()
    $stdoutText = $stdoutTask.Result
    $stderrText = $stderrTask.Result
    if ($process.ExitCode -ne 0) {
      throw 'Prisma migrate deploy falhou; estado incerto e sem repetição.'
    }
  } finally {
    $stdoutText = $null
    $stderrText = $null
    $stdoutTask = $null
    $stderrTask = $null
    $process.Dispose()
  }
}

function Invoke-PrismaDeploy {
  $securePassword = $null
  $passwordBstr = [IntPtr]::Zero
  $passwordText = $null
  $encodedPassword = $null
  $databaseUrl = $null
  $envSnapshot = @()
  $isolatedPrisma = Join-Path $script:work 'isolated-prisma'
  try {
    $securePassword = Read-Host 'Senha de wa_akg_lab para Prisma' -AsSecureString
    if ($null -eq $securePassword -or $securePassword.Length -eq 0) {
      throw 'Credencial ausente; interromper antes do deploy.'
    }
    $passwordBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $passwordText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordBstr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordBstr)
    $passwordBstr = [IntPtr]::Zero
    $encodedPassword = [Uri]::EscapeDataString($passwordText)
    $passwordText = $null

    New-Item -ItemType Directory -Path $isolatedPrisma | Out-Null
    Copy-Item -LiteralPath (Join-Path $prismaRoot 'schema.prisma') -Destination $isolatedPrisma
    Copy-Item -LiteralPath $migrationsRoot -Destination $isolatedPrisma -Recurse
    if (@(Get-ChildItem -LiteralPath $script:work -Force -Recurse -Filter '.env').Count -ne 0) {
      throw '.env inesperado na cópia isolada; interromper.'
    }
    $isolatedMigrations = Join-Path $isolatedPrisma 'migrations'
    $copiedFolders = @(Get-ChildItem -LiteralPath $isolatedMigrations -Directory | Select-Object -ExpandProperty Name | Sort-Object)
    if ($copiedFolders.Count -ne 2 -or
        ($copiedFolders -join '|') -cne (@($baselineName,$b2hName) -join '|')) {
      throw 'Cópia isolada contém migrations ausentes ou adicionais; interromper.'
    }
    if ((Get-FileHash -LiteralPath (Join-Path $isolatedMigrations "$baselineName\migration.sql") -Algorithm SHA256).Hash -cne $baselineHash -or
        (Get-FileHash -LiteralPath (Join-Path $isolatedMigrations "$b2hName\migration.sql") -Algorithm SHA256).Hash -cne $b2hHash -or
        (Get-FileHash -LiteralPath (Join-Path $isolatedMigrations 'migration_lock.toml') -Algorithm SHA256).Hash -cne $lockHash) {
      throw 'Hash da cópia Prisma divergente; interromper.'
    }

    $envNames = @('DATABASE_URL','CHECKPOINT_DISABLE','PRISMA_CONFIG','MYSQL_TEST_LOGIN_FILE','MYSQL_PWD')
    $processEnv = [Environment]::GetEnvironmentVariables('Process')
    foreach ($name in $envNames) {
      $envSnapshot += [pscustomobject]@{
        Name=$name; Present=$processEnv.Contains($name); Value=$processEnv[$name]
      }
    }
    $databaseUrl = "mysql://wa_akg_lab:$encodedPassword@127.0.0.1:3306/wa_akg_homolog?connect_timeout=10&socket_timeout=30"
    [Environment]::SetEnvironmentVariable('DATABASE_URL',$databaseUrl,'Process')
    [Environment]::SetEnvironmentVariable('CHECKPOINT_DISABLE','1','Process')
    [Environment]::SetEnvironmentVariable('PRISMA_CONFIG',$null,'Process')
    [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$script:mysqlLoginFile,'Process')
    [Environment]::SetEnvironmentVariable('MYSQL_PWD',$null,'Process')
    Set-Location -LiteralPath $isolatedPrisma
    Invoke-PrismaProcess -schemaPath (Join-Path $isolatedPrisma 'schema.prisma') `
      -workingDirectory $isolatedPrisma -timeoutSeconds 900
  } finally {
    foreach ($saved in $envSnapshot) {
      if ($saved.Present) { [Environment]::SetEnvironmentVariable($saved.Name,$saved.Value,'Process') }
      else { [Environment]::SetEnvironmentVariable($saved.Name,$null,'Process') }
    }
    $databaseUrl = $null
    $encodedPassword = $null
    $passwordText = $null
    if ($null -ne $securePassword) { $securePassword.Dispose() }
    $securePassword = $null
    if ($passwordBstr -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordBstr)
    }
    Set-Location -LiteralPath $originalLocation
  }
}

function Invoke-GatedDeployFlow {
  param(
    [bool]$Deploy,
    [scriptblock]$Preflight,
    [scriptblock]$Authorize,
    [scriptblock]$DeployAction,
    [scriptblock]$PostCheck,
    [scriptblock]$FailureObservation
  )
  $preflightResult = & $Preflight
  if ($preflightResult -isnot [bool] -or $preflightResult -ne $true) {
    throw 'Preflight reprovado; deploy bloqueado.'
  }
  if (-not $Deploy) { return 'PREFLIGHT=PASS; nenhum deploy solicitado.' }
  $authorized = & $Authorize
  if ($authorized -isnot [bool] -or $authorized -ne $true) {
    throw 'Autorização textual ausente; deploy bloqueado.'
  }
  try {
    $null = & $DeployAction
  } catch {
    try {
      $observation = & $FailureObservation
      if ($observation) { Write-Output $observation }
    } catch {
      Write-Output 'READ_ONLY_OBSERVATION=UNAVAILABLE; stop and inspect manually.'
    }
    throw 'Deploy falhou ou ficou incerto; foi feita somente observação de leitura. Não repetir.'
  }
  try {
    $postResult = & $PostCheck
    if ($postResult -isnot [bool] -or $postResult -ne $true) {
      throw 'Pós-verificação sem retorno Boolean true.'
    }
  } catch {
    try {
      $observation = & $FailureObservation
      if ($observation) { Write-Output $observation }
    } catch {
      Write-Output 'READ_ONLY_OBSERVATION=UNAVAILABLE; stop and inspect manually.'
    }
    throw 'Pós-verificação divergente/incerta; foi feita somente observação de leitura. Não repetir.'
  }
  return 'DEPLOY_AND_POSTCHECK=PASS'
}

function New-TestPreflightSnapshot {
  return @{
    MigrationFolders=@($baselineName,$b2hName)
    BaselineHash=$baselineHash
    B2HHash=$b2hHash
    LockHash=$lockHash
    LockProvider='mysql'
    Database='wa_akg_homolog'
    Account='wa_akg_lab@127.0.0.1'
    Version='8.0.32'
    Port='3306'
    GrantsValid=$true
    History=@(@{
      Name=$baselineName; Checksum=$baselineHash.ToLowerInvariant()
      Finished=$true; NotRolledBack=$true; Steps=0
    })
    Metrics=@{
      TotalTables=20; LegacyTables=19; LegacyColumns=187; CanHandle=0; B2HTables=0;
      HistoryTables=1; EngineCollationMismatches=0; PrimaryTables=19;
      UniqueIndexes=11; NonUniqueIndexes=20; ForeignKeys=17
    }
    DdlEquivalent=$true
  }
}

function New-TestPostflightSnapshot {
  return @{
    History=@(
      @{Name=$baselineName;Checksum=$baselineHash.ToLowerInvariant();Finished=$true;NotRolledBack=$true;Steps=0},
      @{Name=$b2hName;Checksum=$b2hHash.ToLowerInvariant();Finished=$true;NotRolledBack=$true;Steps=1}
    )
    Metrics=@{
      TotalTables=22; LegacyTables=19; LegacyColumns=188; AttendanceTables=1;
      EventTables=1; HistoryTables=1; AttendanceColumns=9; EventColumns=17;
      CanHandleValid=1; AttendanceForeignKeys=2; EventForeignKeys=0; CanHandleCount=1
    }
    DdlEquivalent=$true
  }
}

function Assert-TestRejected([string]$name,[scriptblock]$mutate) {
  $snapshot = New-TestPreflightSnapshot
  & $mutate $snapshot
  $rejected = $false
  try { $null = Assert-PreflightSnapshot $snapshot } catch { $rejected = $true }
  if (-not $rejected) { throw "SelfTest aceitou cenário inválido: $name" }
}

function Assert-DdlFixture([string]$name,[string]$text,[bool]$expected) {
  $path = Join-Path $script:work ('ddl-fixture-' + [guid]::NewGuid().ToString('N') + '.sql')
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [IO.File]::WriteAllText($path,$text,$utf8)
  $actual = Test-DdlEquivalence -mode post -livePath $path
  if ($actual -ne $expected) {
    throw "SelfTest comparador DDL: $name; esperado=$expected; $script:lastDdlComparison"
  }
}

function Invoke-SelfTests {
  $script:simulatedCalls = @{
    Authorize=0; Deploy=0; Post=0; Observe=0
  }
  $tempOriginal = $script:work
  $tempDir = Join-Path $env:TEMP ('waakg-b2h-selftest-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tempDir | Out-Null
  $script:work = $tempDir
  try {
    Assert-VersionedFiles
    if ((Assert-PreflightSnapshot (New-TestPreflightSnapshot)) -isnot [bool]) {
      throw 'SelfTest preflight aprovado não retornou Boolean.'
    }
    if (-not (Test-Path -LiteralPath $homologatedExport) -or
        (Get-FileHash -LiteralPath $homologatedExport -Algorithm SHA256).Hash -cne $homologatedExportHash) {
      throw 'Exportação homologada P6-H ausente ou com hash divergente.'
    }
    if (-not (Test-DdlEquivalence -mode pre -livePath $homologatedExport)) {
      throw "SelfTest não reconheceu DDLs homologados P6-H: $script:lastDdlComparison"
    }
    Assert-TestRejected 'baseline ausente' { param($s) $s.History=@() }
    Assert-TestRejected 'checksum baseline divergente' { param($s) $s.History[0].Checksum='00' }
    Assert-TestRejected 'B2-H já aplicada' {
      param($s)
      $s.History += @{Name=$b2hName;Checksum=$b2hHash.ToLowerInvariant();Finished=$true;NotRolledBack=$true;Steps=1}
    }
    Assert-TestRejected 'migration extra pendente' {
      param($s) $s.MigrationFolders += '20261111154900_extra'
    }
    Assert-TestRejected 'migration falhada/incompleta' { param($s) $s.History[0].Finished=$false }
    Assert-TestRejected 'grant fora do laboratório' { param($s) $s.GrantsValid=$false }
    Assert-TestRejected 'canHandle preexistente' { param($s) $s.Metrics.CanHandle=1 }
    Assert-TestRejected 'tabela B2-H preexistente' { param($s) $s.Metrics.B2HTables=1 }
    Assert-TestRejected 'integridade de migration divergente' { param($s) $s.B2HHash='00' }
    Assert-TestRejected 'lock divergente' { param($s) $s.LockProvider='postgresql' }
    Assert-TestRejected 'DDL divergente' { param($s) $s.DdlEquivalent=$false }
    Assert-TestRejected 'identidade divergente' { param($s) $s.Database='whatzap' }
    Assert-TestRejected 'colunas/índices/FKs divergentes' { param($s) $s.Metrics.ForeignKeys=16 }
    $validGrants = @(
      'GRANT USAGE ON *.* TO `wa_akg_lab`@`127.0.0.1`',
      'GRANT CREATE, ALTER, INDEX, REFERENCES, SELECT, INSERT, UPDATE, DELETE ON `wa_akg_homolog`.* TO `wa_akg_lab`@`127.0.0.1`'
    )
    if ((Assert-GrantSnapshot $validGrants) -ne $true) {
      throw 'SelfTest não aprovou grants de laboratório válidos.'
    }
    foreach ($badGrant in @(
      'GRANT SELECT ON `whatzap`.* TO `wa_akg_lab`@`127.0.0.1`',
      'GRANT SELECT ON *.* TO `wa_akg_lab`@`127.0.0.1`'
    )) {
      $grantRejected = $false
      try { $null = Assert-GrantSnapshot @($validGrants[0],$badGrant) } catch { $grantRejected = $true }
      if (-not $grantRejected) { throw 'SelfTest aceitou grant fora do laboratório.' }
    }
    $postSnapshot = New-TestPostflightSnapshot
    if ((Assert-PostflightSnapshot $postSnapshot) -ne $true) {
      throw 'SelfTest pós-verificação aprovada falhou.'
    }
    foreach ($change in @('checksum','extra-table','ddl')) {
      $brokenPost = New-TestPostflightSnapshot
      if ($change -eq 'checksum') { $brokenPost.History[1].Checksum='00' }
      if ($change -eq 'extra-table') { $brokenPost.Metrics.TotalTables=23 }
      if ($change -eq 'ddl') { $brokenPost.DdlEquivalent=$false }
      $postRejected = $false
      try { $null = Assert-PostflightSnapshot $brokenPost } catch { $postRejected = $true }
      if (-not $postRejected) { throw "SelfTest aceitou pós-verificação divergente: $change" }
    }

    $processEnv = [Environment]::GetEnvironmentVariables('Process')
    $oldLoginWasSet = $processEnv.Contains('MYSQL_TEST_LOGIN_FILE')
    $oldLoginValue = $processEnv['MYSQL_TEST_LOGIN_FILE']
    $oldPwdWasSet = $processEnv.Contains('MYSQL_PWD')
    $oldPwdValue = $processEnv['MYSQL_PWD']
    try {
      [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE','synthetic-prior-login-path','Process')
      [Environment]::SetEnvironmentVariable('MYSQL_PWD','synthetic-only-password','Process')
      $script:mysqlLoginFile = Join-Path $tempDir 'login-paths-absent.cnf'
      $probe = Invoke-WithMysqlLoginIsolation {
        if ([Environment]::GetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE','Process') -cne $script:mysqlLoginFile -or
            $null -ne [Environment]::GetEnvironmentVariable('MYSQL_PWD','Process') -or
            (Test-Path -LiteralPath $script:mysqlLoginFile)) {
          throw 'Isolamento de credenciais MySQL falhou.'
        }
        'simulated'
      }
      if ($probe -cne 'simulated' -or
          [Environment]::GetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE','Process') -cne 'synthetic-prior-login-path' -or
          [Environment]::GetEnvironmentVariable('MYSQL_PWD','Process') -cne 'synthetic-only-password') {
        throw 'Ambiente MySQL não foi restaurado após sucesso.'
      }
      $failed = $false
      try { Invoke-WithMysqlLoginIsolation { throw 'synthetic client failure' } | Out-Null }
      catch { $failed = $true }
      if (-not $failed -or
          [Environment]::GetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE','Process') -cne 'synthetic-prior-login-path' -or
          [Environment]::GetEnvironmentVariable('MYSQL_PWD','Process') -cne 'synthetic-only-password') {
        throw 'Ambiente MySQL não foi restaurado após erro.'
      }
    } finally {
      if ($oldLoginWasSet) {
        [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$oldLoginValue,'Process')
      } else {
        [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$null,'Process')
      }
      if ($oldPwdWasSet) {
        [Environment]::SetEnvironmentVariable('MYSQL_PWD',$oldPwdValue,'Process')
      } else {
        [Environment]::SetEnvironmentVariable('MYSQL_PWD',$null,'Process')
      }
      $oldLoginValue = $null
      $oldPwdValue = $null
      $script:mysqlLoginFile = $null
    }

    $fixtureLive = Join-Path $tempDir 'synthetic-mysqldump.sql'
    $exportText = [IO.File]::ReadAllText($homologatedExport)
    $sessionMatch = [regex]::Match($exportText,'(?is)CREATE TABLE `sessionaccess` \(.*?\) ENGINE=[^;]+;')
    if (-not $sessionMatch.Success) { throw 'SelfTest não extraiu sessionaccess da exportação P6-H.' }
    $sessionDdl = $sessionMatch.Value
    $columnPattern = '(?m)^([ \t]*`userId` varchar\(191\) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,[ \t]*\r?\n)'
    if ($sessionDdl -notmatch $columnPattern) { throw 'SelfTest não encontrou sessionaccess.userId na exportação P6-H.' }
    $mutatedSessionDdl = [regex]::Replace($sessionDdl,$columnPattern,{
      param($match)
      $match.Groups[1].Value + "  ``canHandle`` tinyint(1) NOT NULL DEFAULT '0',`n"
    },1)
    $fixtureLiveText = $exportText.Replace($sessionDdl,$mutatedSessionDdl)
    $b2hFixture = [regex]::Replace([IO.File]::ReadAllText($b2hPath),
      '(?is)ALTER\s+TABLE\s+`sessionaccess`.*?;\s*','')
    $b2hFixture = [regex]::Replace($b2hFixture,'(?i)\bVARCHAR\(191\)(?=\s+(?:NOT NULL|NULL))',
      'varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
    $b2hFixture = [regex]::Replace($b2hFixture,'(?i)\bTEXT(?=\s+NOT NULL)',
      'text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
    $b2hFixture = [regex]::Replace($b2hFixture,'(?is)(`(?:state|type|actorType|previousState)`\s+ENUM\()(.*?)(\))(\s+(?:NOT NULL|NULL))',{
      param($match)
      $enumValues = [regex]::Replace($match.Groups[2].Value,'\s+',' ').Trim()
      $match.Groups[1].Value + $enumValues + $match.Groups[3].Value +
        ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci' + $match.Groups[4].Value
    })
    $fixtureLiveText += "`n" + $b2hFixture
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($fixtureLive,$fixtureLiveText,$utf8)
    if ((Get-FileHash -LiteralPath $fixtureLive -Algorithm SHA256).Hash -eq $homologatedExportHash) {
      throw 'SelfTest fixture pós-B2-H deveria ser sintética, não o DDL legado original.'
    }
    if (-not (Test-DdlEquivalence -mode post -livePath $fixtureLive)) {
      throw "SelfTest comparador post não reconheceu B2-H sintética equivalente: $script:lastDdlComparison"
    }
    $wrongOrderSession = [regex]::Replace($mutatedSessionDdl,
      '(?m)^[ \t]*`canHandle` tinyint\(1\) NOT NULL DEFAULT ''0'',\r?\n','')
    $wrongOrderSession = [regex]::Replace($wrongOrderSession,
      '(?m)^([ \t]*`createdAt` datetime\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP\(3\),)$',
      ('$1' + "`n  ``canHandle`` tinyint(1) NOT NULL DEFAULT '0',"))
    if ([regex]::Matches($wrongOrderSession,'(?i)`canHandle`').Count -ne 1 -or
        $wrongOrderSession.IndexOf('`canHandle`',[StringComparison]::Ordinal) -lt
        $wrongOrderSession.IndexOf('`createdAt`',[StringComparison]::Ordinal)) {
      throw 'SelfTest não construiu corretamente o caso de ordem incorreta.'
    }
    $wrongOrderText = $fixtureLiveText.Replace($mutatedSessionDdl,$wrongOrderSession)
    Assert-DdlFixture 'canHandle em posição incorreta' $wrongOrderText $false
    Assert-DdlFixture 'índice renomeado' `
      $fixtureLiveText.Replace('conversationevent_attendanceId_version_idx','synthetic_wrong_index') $false
    Assert-DdlFixture 'índice ausente' `
      $fixtureLiveText.Replace('KEY `conversationevent_attendanceId_version_idx` (`attendanceId`, `version`),','') $false
    Assert-DdlFixture 'FK divergente' `
      $fixtureLiveText.Replace('ON DELETE SET NULL ON UPDATE CASCADE','ON DELETE CASCADE ON UPDATE CASCADE') $false
    Assert-DdlFixture 'default divergente' `
      $fixtureLiveText.Replace("DEFAULT 'AUTOMATED'","DEFAULT 'HUMAN_ACTIVE'") $false
    Assert-DdlFixture 'tipo divergente' `
      $fixtureLiveText.Replace('`jidHash` BINARY(32) NOT NULL','`jidHash` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL') $false
    Assert-DdlFixture 'nullability divergente' `
      $fixtureLiveText.Replace('`assignedUserId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL','`assignedUserId` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL') $false
    Assert-DdlFixture 'collation divergente' `
      $fixtureLiveText.Replace('CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci','CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci') $false
    Assert-DdlFixture 'tabela adicional' `
      ($fixtureLiveText + "`nCREATE TABLE ``unexpected`` (``id`` int NOT NULL);") $false
    $duplicateMatch = [regex]::Match($exportText,'(?is)CREATE TABLE `authstate` \(.*?\) ENGINE=[^;]+;')
    if (-not $duplicateMatch.Success) { throw 'SelfTest não encontrou tabela para teste de duplicidade.' }
    Assert-DdlFixture 'tabela duplicada' ($fixtureLiveText + "`n" + $duplicateMatch.Value) $false
    Assert-DdlFixture 'comando inesperado' ($fixtureLiveText + "`nINSERT INTO `session` (`id`) VALUES ('x');") $false

    $preflightPass = { return $true }
    $preflightFail = { throw 'Preflight sintético reprovado.' }
    $authorize = { $script:simulatedCalls.Authorize++; return $true }
    $deploy = { $script:simulatedCalls.Deploy++ }
    $post = { $script:simulatedCalls.Post++; return $true }
    $observe = { $script:simulatedCalls.Observe++; return $null }
    $result = Invoke-GatedDeployFlow -Deploy $false -Preflight $preflightPass `
      -Authorize $authorize -DeployAction $deploy -PostCheck $post -FailureObservation $observe
    if ($result -cnotmatch '^PREFLIGHT=PASS' -or $script:simulatedCalls.Deploy -ne 0 -or
        $script:simulatedCalls.Authorize -ne 0) {
      throw 'SelfTest executou ação sem switch explícito.'
    }
    $result = Invoke-GatedDeployFlow -Deploy $true -Preflight $preflightPass `
      -Authorize $authorize -DeployAction $deploy -PostCheck $post -FailureObservation $observe
    if ($result -cne 'DEPLOY_AND_POSTCHECK=PASS' -or $script:simulatedCalls.Deploy -ne 1) {
      throw 'SelfTest deploy simulado aprovado falhou.'
    }
    $deployBefore = $script:simulatedCalls.Deploy
    $rejected = $false
    try {
      $null = Invoke-GatedDeployFlow -Deploy $true -Preflight $preflightFail `
        -Authorize $authorize -DeployAction $deploy -PostCheck $post -FailureObservation $observe
    } catch { $rejected = $true }
    if (-not $rejected -or $script:simulatedCalls.Deploy -ne $deployBefore) {
      throw 'SelfTest preflight reprovado alcançou deploy.'
    }
    $authorizationDenied = { $script:simulatedCalls.Authorize++; return $false }
    $rejected = $false
    try {
      $null = Invoke-GatedDeployFlow -Deploy $true -Preflight $preflightPass `
        -Authorize $authorizationDenied -DeployAction $deploy -PostCheck $post -FailureObservation $observe
    } catch { $rejected = $true }
    if (-not $rejected -or $script:simulatedCalls.Deploy -ne $deployBefore) {
      throw 'SelfTest autorização ausente alcançou deploy.'
    }

    foreach ($failureKind in @('failure','timeout-uncertain')) {
      $beforeDeploy = $script:simulatedCalls.Deploy
      $beforeObserve = $script:simulatedCalls.Observe
      if ($failureKind -eq 'timeout-uncertain') {
        $throwingDeploy = { $script:simulatedCalls.Deploy++; throw [TimeoutException]::new('synthetic timeout') }
      } else {
        $throwingDeploy = { $script:simulatedCalls.Deploy++; throw 'synthetic deploy failure' }
      }
      $rejected = $false
      try {
        $null = Invoke-GatedDeployFlow -Deploy $true -Preflight $preflightPass `
          -Authorize $authorize -DeployAction $throwingDeploy -PostCheck $post -FailureObservation $observe
      } catch { $rejected = $true }
      if (-not $rejected -or $script:simulatedCalls.Deploy -ne ($beforeDeploy+1) -or
          $script:simulatedCalls.Observe -ne ($beforeObserve+1)) {
        throw "SelfTest repetiu deploy ou omitiu observação somente leitura: $failureKind; deploy=$($script:simulatedCalls.Deploy)/$beforeDeploy observe=$($script:simulatedCalls.Observe)/$beforeObserve rejected=$rejected"
      }
    }
    $beforeDeploy = $script:simulatedCalls.Deploy
    $beforeObserve = $script:simulatedCalls.Observe
    $badPost = { $script:simulatedCalls.Post++; throw 'synthetic postcheck divergence' }
    $rejected = $false
    try {
      $null = Invoke-GatedDeployFlow -Deploy $true -Preflight $preflightPass `
        -Authorize $authorize -DeployAction $deploy -PostCheck $badPost -FailureObservation $observe
    } catch { $rejected = $true }
    if (-not $rejected -or $script:simulatedCalls.Deploy -ne ($beforeDeploy+1) -or
        $script:simulatedCalls.Observe -ne ($beforeObserve+1)) {
      throw 'SelfTest pós-verificação divergente repetiu deploy ou não observou leitura.'
    }

    $global:LASTEXITCODE = 0
    'SELFTEST=PASS; P6-H export e 19 tabelas comparados; fixture mysqldump, charset/collation repetidos e BOOLEAN/TINYINT(1) aceitos; ordem, tipo, índice, FK, default, nullability, collation, tabela extra/duplicada e SQL inesperado rejeitados; B2-H: attendance 9 colunas/4 índices/2 FKs, event 17 colunas/5 índices/0 FKs; canHandle após userId na posição 4; MySQL e Prisma reais não invocados.'
  } finally {
    $script:work = $tempOriginal
    if (Test-Path -LiteralPath $tempDir) { Remove-Item -LiteralPath $tempDir -Recurse -Force }
  }
}

if ($SelfTest -and $DeployB2H) {
  throw 'Use -SelfTest ou -DeployB2H, nunca ambos.'
}
if ($SelfTest) {
  Invoke-SelfTests
  return
}

$script:work = Join-Path $env:TEMP ('waakg-b2h-deploy-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $script:work | Out-Null
  $script:mysqlLoginFile = Join-Path $script:work 'mysql-login-paths-disabled.cnf'
  if (Test-Path -LiteralPath $script:mysqlLoginFile) {
    throw 'MYSQL_TEST_LOGIN_FILE deve apontar para caminho inexistente; interromper.'
  }
  $authorize = {
    (Read-Host 'Digite DEPLOY SOMENTE B2-H em wa_akg_homolog para autorizar') -ceq
      'DEPLOY SOMENTE B2-H em wa_akg_homolog'
  }
  $result = Invoke-GatedDeployFlow -Deploy ([bool]$DeployB2H) `
    -Preflight { Assert-LabPreflight } `
    -Authorize $authorize `
    -DeployAction { Invoke-PrismaDeploy } `
    -PostCheck { Assert-LabPostflight } `
    -FailureObservation { Invoke-ReadOnlyObservation }
  $result
} finally {
  Set-Location -LiteralPath $originalLocation
  if ($script:work -and (Test-Path -LiteralPath $script:work)) {
    Remove-Item -LiteralPath $script:work -Recurse -Force
  }
  $script:mysqlLoginFile = $null
}
