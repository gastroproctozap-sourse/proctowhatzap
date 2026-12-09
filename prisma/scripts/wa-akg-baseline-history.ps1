[CmdletBinding()]
param(
  [switch]$RegisterBaseline,
  [switch]$VerifyOnly,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'

$root = 'C:\whatzap'
$mysql = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe'
$mysqldump = 'C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe'
$prisma = 'C:\whatzap\node_modules\.bin\prisma.cmd'
$baseline = Join-Path $root 'prisma\migrations\20261111154700_legacy_baseline\migration.sql'
$b2h = Join-Path $root 'prisma\migrations\20261111154800_b2_h_attendance\migration.sql'
$hashBaseline = '68A96078C1D06A4444749E257784A2ED7C4C0A3DB7B768B07B27C526E755D57E'
$hashB2H = '5135A4BD4E29B0B36BEEC0EE4BAE43712418959EF3645DDAF0D8DF6587CD2962'
$legacyTables = @('authstate','autoreply','botconfig','broadcastlog','broadcastrecipient','chatlabel','contact','group','label','message','notification','scheduledmessage','session','sessionaccess','story','systemconfig','user','webhook','webhooklog')
$legacySql = ($legacyTables | ForEach-Object { "'$_'" }) -join ','
$envNames = @('DATABASE_URL','CHECKPOINT_DISABLE','PRISMA_CONFIG')
$originalLocation = Get-Location
$script:mysqlLoginFile = $null
$script:simulatedResolveCalls = @()

function Get-LabMysqlArgs([string]$sql) {
  return @(
    '--no-defaults','--protocol=TCP',
    '--host=127.0.0.1','--port=3306','--connect-timeout=10',
    '--user=wa_akg_lab','--password','--database=wa_akg_homolog',
    '--batch','--raw','--skip-column-names','--execute',$sql
  )
}

function Get-LabMysqlDumpArgs {
  param([string[]]$Tables)
  return @(
    '--no-defaults','--protocol=TCP',
    '--host=127.0.0.1','--port=3306',
    '--user=wa_akg_lab','--password','--no-data','--skip-add-drop-table',
    '--no-tablespaces','--skip-triggers','--skip-comments','--skip-lock-tables',
    '--skip-add-locks','--skip-disable-keys','wa_akg_homolog'
  ) + $Tables
}

function Invoke-WithMysqlLoginIsolation([scriptblock]$Action) {
  if ([string]::IsNullOrWhiteSpace($script:mysqlLoginFile)) {
    throw 'Caminho isolado de login file não configurado.'
  }
  if (Test-Path -LiteralPath $script:mysqlLoginFile) {
    throw 'MYSQL_TEST_LOGIN_FILE deve apontar para caminho inexistente; interromper.'
  }

  $processEnv = [Environment]::GetEnvironmentVariables('Process')
  $wasSet = $processEnv.Contains('MYSQL_TEST_LOGIN_FILE')
  $previousValue = $processEnv['MYSQL_TEST_LOGIN_FILE']
  try {
    [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$script:mysqlLoginFile,'Process')
    return (& $Action)
  } finally {
    if ($wasSet) {
      [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$previousValue,'Process')
    } else {
      [Environment]::SetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE',$null,'Process')
    }
    $previousValue = $null
  }
}

function Invoke-LabMysql([string]$sql) {
  return (Invoke-WithMysqlLoginIsolation {
    $argsMysql = Get-LabMysqlArgs $sql
    $rows = & $mysql @argsMysql
    if ($LASTEXITCODE -ne 0) { throw 'Leitura MySQL falhou/expirou; interromper, sem repetir.' }
    return $rows
  })
}

function Invoke-LabMysqlDump([string[]]$Arguments,[string]$OutputPath) {
  $null = Invoke-WithMysqlLoginIsolation {
    & $mysqldump @Arguments | Set-Content -LiteralPath $OutputPath -Encoding UTF8
    if ($LASTEXITCODE -ne 0) { throw 'Export schema-only falhou/expirou; interromper.' }
  } | Out-Null
}

function Assert-Hashes {
  if ((Get-FileHash -LiteralPath $baseline -Algorithm SHA256).Hash -cne $hashBaseline -or
      (Get-FileHash -LiteralPath $b2h -Algorithm SHA256).Hash -cne $hashB2H) {
    throw 'Hash divergente; interromper.'
  }
}

function Assert-LabPreflight {
  Assert-Hashes
  foreach ($exe in @($mysql,$mysqldump,$prisma)) {
    if (-not (Test-Path -LiteralPath $exe)) { throw 'Ferramenta necessária ausente; interromper.' }
  }

  $identity = @(Invoke-LabMysql 'SELECT DATABASE(), CURRENT_USER(), VERSION(), @@port;' |
    Where-Object { $_ -match '\S' })
  if ($identity.Count -ne 1) { throw 'Identidade ausente/ambígua; interromper.' }
  $db, $account, $version, $port = $identity[0].ToString() -split "`t", 4
  if ($db -cne 'wa_akg_homolog' -or $account -cne 'wa_akg_lab@127.0.0.1' -or
      $version -notmatch '^8\.0\.32(?:-|$)' -or $port -cne '3306') {
    throw 'Host/porta/database/conta/versão divergente; interromper.'
  }

  $grants = @(Invoke-LabMysql 'SHOW GRANTS FOR CURRENT_USER();' |
    ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
  if ($grants.Count -eq 0) { throw 'Grants não verificáveis; interromper.' }
  foreach ($grant in $grants) {
    if ($grant -match '(?i)^GRANT\s+USAGE\s+ON\s+\*\.\*') { continue }
    if ($grant -match '(?i)^GRANT\s+.+\s+ON\s+`?wa_akg_homolog`?\s*\.') { continue }
    throw 'Grant fora do schema wa_akg_homolog; interromper.'
  }

  $metricsSql = @"
SELECT
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME <> '_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='sessionaccess' AND COLUMN_NAME='canHandle'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ('conversationattendance','conversationevent')),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ($legacySql) AND (ENGINE <> 'InnoDB' OR TABLE_COLLATION <> 'utf8mb4_unicode_ci')),
 (SELECT COUNT(DISTINCT TABLE_NAME) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND INDEX_NAME='PRIMARY' AND TABLE_NAME IN ($legacySql)),
 (SELECT COUNT(*) FROM (SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND INDEX_NAME <> 'PRIMARY' AND NON_UNIQUE=0 AND TABLE_NAME IN ($legacySql)) AS u),
 (SELECT COUNT(*) FROM (SELECT DISTINCT TABLE_NAME, INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA='wa_akg_homolog' AND NON_UNIQUE=1 AND TABLE_NAME IN ($legacySql)) AS n),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='wa_akg_homolog' AND CONSTRAINT_TYPE='FOREIGN KEY' AND TABLE_NAME IN ($legacySql));
"@
  $metricRows = @(Invoke-LabMysql $metricsSql | Where-Object { $_ -match '\S' })
  if ($metricRows.Count -ne 1) { throw 'Metadados ausentes/ambíguos; interromper.' }
  $actual = @($metricRows[0].ToString() -split "`t" | ForEach-Object { [int]$_ })
  $expected = @(19,19,187,0,0,0,0,19,11,20,17)
  if ($actual.Count -ne $expected.Count) { throw 'Metadados incompletos; interromper.' }
  for ($i = 0; $i -lt $expected.Count; $i++) {
    if ($actual[$i] -ne $expected[$i]) { throw 'Contagem/estrutura-base divergente; interromper.' }
  }

  $liveDdl = Join-Path $script:work 'installed-schema.sql'
  $dumpArgs = Get-LabMysqlDumpArgs $legacyTables
  Invoke-LabMysqlDump -Arguments $dumpArgs -OutputPath $liveDdl
  if (-not (Test-Path -LiteralPath $liveDdl)) {
    throw 'Export schema-only falhou/expirou; interromper.'
  }
  $liveText = Get-Content -LiteralPath $liveDdl -Raw
  if ($liveText -match '(?im)^\s*(DROP\s+TABLE|INSERT\b|UPDATE\b|DELETE\b|TRUNCATE\b)') {
    throw 'Export inesperado com DDL destrutivo ou dados; interromper.'
  }

  $baseJson = ConvertTo-Json -InputObject $baseline -Compress
  $liveJson = ConvertTo-Json -InputObject $liveDdl -Compress
  $ddlComparator = @'
const fs=require('fs');
const base=fs.readFileSync(__BASE_JSON__,'utf8');
const live=fs.readFileSync(__LIVE_JSON__,'utf8');
function norm(s){let o='',q=null;for(let i=0;i<s.length;i++){const c=s[i];if(q){o+=c;if(c==='\\'&&i+1<s.length){o+=s[++i];continue}if(c===q){if(s[i+1]===q){o+=s[++i];continue}q=null}continue}if(c==='`'){q='`';o+=c;continue}if(c==="'"||c==='"'){q=c;o+=c;continue}o+=c.toLowerCase()}return o.replace(/\bcharacter\s+set\s+utf8mb4\s+collate\s+utf8mb4_unicode_ci\b/g,'collate utf8mb4_unicode_ci').replace(/\bdefault\s+character\s+set\b/g,'default charset').replace(/\s+/g,' ').replace(/\s*([(),=])\s*/g,'$1').trim()}
function tables(s){const out=new Map(),r=/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`([^`]+)`\s*\(/ig;let m;while((m=r.exec(s))){const open=r.lastIndex-1;let d=0,q=null,close=-1;for(let i=open;i<s.length;i++){const c=s[i];if(q){if(c==='\\'){i++;continue}if(c===q){if(s[i+1]===q){i++;continue}q=null}continue}if(c==='`'||c==="'"||c==='"'){q=c;continue}if(c==='(')d++;else if(c===')'&&--d===0){close=i;break}}if(close<0)throw Error('DDL incompleto');let end=close+1;while(end<s.length&&s[end]!==';')end++;out.set(m[1].toLowerCase(),norm(s.slice(m.index,end+1)));r.lastIndex=end+1}return out}
const a=tables(base),b=tables(live),diffs=[];if(a.size!==19||b.size!==19)diffs.push('table count');for(const [n,v] of a)if(!b.has(n)||b.get(n)!==v)diffs.push(n);for(const n of b.keys())if(!a.has(n))diffs.push(n);if(diffs.length){console.log('DDL_EQUIVALENT=NO '+[...new Set(diffs)].join(','));process.exit(1)}console.log('DDL_EQUIVALENT=YES');
'@
  $ddlComparator = $ddlComparator.Replace('__BASE_JSON__',$baseJson).Replace('__LIVE_JSON__',$liveJson)
  $node = (Get-Command node -ErrorAction Stop).Source
  $comparison = $ddlComparator | & $node -
  if ($LASTEXITCODE -ne 0 -or ($comparison -join '') -cne 'DDL_EQUIVALENT=YES') {
    throw 'Comparação integral do DDL divergente/incerta; interromper.'
  }
  Assert-Hashes
  return $true
}

function Invoke-PrismaResolve {
  $oldLocation = Get-Location
  $envSnapshot = @()
  $securePassword = $null
  $passwordBstr = [IntPtr]::Zero
  $passwordText = $null
  $encodedPassword = $null
  $labUrl = $null
  try {
    $securePassword = Read-Host 'Senha de wa_akg_lab para Prisma' -AsSecureString
    if ($null -eq $securePassword) { throw 'Credencial ausente; interromper.' }
    $passwordBstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $passwordText = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordBstr)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordBstr)
    $passwordBstr = [IntPtr]::Zero
    $encodedPassword = [Uri]::EscapeDataString($passwordText)
    $passwordText = $null

    $isolatedPrisma = Join-Path $script:work 'prisma'
    New-Item -ItemType Directory -Path $isolatedPrisma | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'prisma\schema.prisma') -Destination $isolatedPrisma
    Copy-Item -LiteralPath (Join-Path $root 'prisma\migrations') -Destination $isolatedPrisma -Recurse
    if (Get-ChildItem -LiteralPath $script:work -Force -Recurse -Filter '.env') {
      throw '.env inesperado na cópia isolada; interromper.'
    }
    if ((Get-FileHash (Join-Path $isolatedPrisma 'migrations\20261111154700_legacy_baseline\migration.sql') -Algorithm SHA256).Hash -cne $hashBaseline -or
        (Get-FileHash (Join-Path $isolatedPrisma 'migrations\20261111154800_b2_h_attendance\migration.sql') -Algorithm SHA256).Hash -cne $hashB2H) {
      throw 'Hash da cópia Prisma divergente; interromper.'
    }

    $processEnv = [Environment]::GetEnvironmentVariables('Process')
    foreach ($name in $envNames) {
      $envSnapshot += [pscustomobject]@{ Name=$name; Present=$processEnv.Contains($name); Value=$processEnv[$name] }
    }
    $labUrl = "mysql://wa_akg_lab:$encodedPassword@127.0.0.1:3306/wa_akg_homolog?connect_timeout=10&socket_timeout=30"
    [Environment]::SetEnvironmentVariable('DATABASE_URL',$labUrl,'Process')
    [Environment]::SetEnvironmentVariable('CHECKPOINT_DISABLE','1','Process')
    [Environment]::SetEnvironmentVariable('PRISMA_CONFIG',$null,'Process')
    Set-Location -LiteralPath $script:work
    & $prisma migrate resolve --schema (Join-Path $isolatedPrisma 'schema.prisma') --applied '20261111154700_legacy_baseline' *> $null
    if ($LASTEXITCODE -ne 0) { throw 'resolve falhou/expirou; não repetir. Use -VerifyOnly.' }
  } finally {
    foreach ($saved in $envSnapshot) {
      if ($saved.Present) { [Environment]::SetEnvironmentVariable($saved.Name,$saved.Value,'Process') }
      else { [Environment]::SetEnvironmentVariable($saved.Name,$null,'Process') }
    }
    $labUrl = $null
    $passwordText = $null
    $encodedPassword = $null
    $securePassword = $null
    if ($passwordBstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordBstr) }
    Set-Location -LiteralPath $oldLocation
  }
}

function Invoke-Postflight {
  $identity = @(Invoke-LabMysql 'SELECT DATABASE(), CURRENT_USER(), VERSION(), @@port;' |
    Where-Object { $_ -match '\S' })
  if ($identity.Count -ne 1) { throw 'Identidade pós-registro ausente/ambígua; parar.' }
  $db, $account, $version, $port = $identity[0].ToString() -split "`t", 4
  if ($db -cne 'wa_akg_homolog' -or $account -cne 'wa_akg_lab@127.0.0.1' -or
      $version -notmatch '^8\.0\.32(?:-|$)' -or $port -cne '3306') {
    throw 'Identidade pós-registro divergente; parar.'
  }

  $historySql = @'
SELECT COUNT(*), COALESCE(SUM(finished_at IS NOT NULL AND rolled_back_at IS NULL),0),
       COALESCE(SUM(applied_steps_count=0),0), COALESCE(MIN(LOWER(checksum)),''),
       COALESCE(MAX(LOWER(checksum)),'')
FROM `wa_akg_homolog`.`_prisma_migrations`
WHERE migration_name='20261111154700_legacy_baseline';
'@
  $history = @(Invoke-LabMysql $historySql | Where-Object { $_ -match '\S' })
  if ($history.Count -ne 1) { throw 'Histórico pós-registro não verificável; parar.' }
  $h = $history[0].ToString() -split "`t", 5
  $expectedChecksum = '68a96078c1d06a4444749e257784a2ed7c4c0a3db7b768b07b27c526e755d57e'
  if ($h[0] -ne '1' -or $h[1] -ne '1' -or $h[2] -ne '1' -or
      $h[3] -cne $expectedChecksum -or $h[4] -cne $expectedChecksum) {
    throw 'Baseline ausente, duplicado ou divergente; parar e não repetir resolve.'
  }

  $b2HistorySql = @'
SELECT COUNT(*)
FROM `wa_akg_homolog`.`_prisma_migrations`
WHERE migration_name='20261111154800_b2_h_attendance';
'@
  $b2History = @(Invoke-LabMysql $b2HistorySql | Where-Object { $_ -match '\S' })
  if ($b2History.Count -ne 1 -or $b2History[0].ToString().Trim() -ne '0') {
    throw 'B2-H aparece no histórico; parar.'
  }

  $legacyStateSql = @'
SELECT
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME <> '_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ('authstate','autoreply','botconfig','broadcastlog','broadcastrecipient','chatlabel','contact','group','label','message','notification','scheduledmessage','session','sessionaccess','story','systemconfig','user','webhook','webhooklog')),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME='sessionaccess' AND COLUMN_NAME='canHandle'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_NAME IN ('conversationattendance','conversationevent'));
'@
  $legacyState = @(Invoke-LabMysql $legacyStateSql | Where-Object { $_ -match '\S' })
  if ($legacyState.Count -ne 1) { throw 'Contagem legada não verificável; parar.' }
  $l = $legacyState[0].ToString() -split "`t", 4
  if ($l[0] -ne '19' -or $l[1] -ne '187' -or $l[2] -ne '0' -or $l[3] -ne '0') {
    throw 'Esperadas 19 tabelas e 187 colunas legadas, sem canHandle ou tabelas B2-H; parar.'
  }

  $physicalCountSql = @'
SELECT
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE' AND TABLE_NAME='_prisma_migrations'),
 (SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='wa_akg_homolog' AND TABLE_TYPE='BASE TABLE');
'@
  $physical = @(Invoke-LabMysql $physicalCountSql | Where-Object { $_ -match '\S' })
  if ($physical.Count -ne 1) { throw 'Contagem física não verificável; parar.' }
  $p = $physical[0].ToString() -split "`t", 2
  if ($p[0] -ne '1' -or $p[1] -ne '20') {
    throw 'Esperadas uma tabela _prisma_migrations e 20 tabelas físicas; parar.'
  }
}

function Invoke-GatedBaselineFlow {
  param(
    [bool]$Register,
    [scriptblock]$Preflight,
    [scriptblock]$RegistrationAction
  )
  $preflightPassed = & $Preflight
  if ($preflightPassed -isnot [bool] -or $preflightPassed -ne $true) {
    throw 'Preflight reprovado; registro bloqueado.'
  }
  if ($Register) { $null = & $RegistrationAction }
  return $true
}

function Invoke-SelfTests {
  $script:simulatedResolveCalls = @()
  $pass = { return $true }
  $fail = { throw 'Falha de preflight simulada.' }
  $falseReturn = { return $false }
  $simulatedResolve = { $script:simulatedResolveCalls += 'resolve-simulado' }

  $mysqlArgs = Get-LabMysqlArgs 'SELECT 1;'
  $dumpArgs = Get-LabMysqlDumpArgs @('authstate')
  $forbiddenLoginOption = '--no-' + 'login-paths'
  foreach ($argSet in @(@($mysqlArgs),@($dumpArgs))) {
    if ($argSet[0] -cne '--no-defaults' -or $argSet -contains $forbiddenLoginOption) {
      throw 'Argumentos de cliente incompatíveis.'
    }
    foreach ($required in @('--protocol=TCP','--host=127.0.0.1','--port=3306','--user=wa_akg_lab','--password')) {
      if ($argSet -notcontains $required) { throw "Argumento obrigatório ausente: $required" }
    }
  }
  if ($mysqlArgs -notcontains '--connect-timeout=10' -or
      $mysqlArgs -contains '--net-read-timeout=30' -or
      $dumpArgs -contains '--connect-timeout=10' -or
      $dumpArgs -contains '--net-read-timeout=30') {
    throw 'Opção de timeout incompatível com o cliente correspondente.'
  }
  if ($mysqlArgs -notcontains '--database=wa_akg_homolog' -or $dumpArgs -notcontains 'wa_akg_homolog') {
    throw 'Database explícito ausente dos argumentos.'
  }

  $processEnv = [Environment]::GetEnvironmentVariables('Process')
  $loginWasSet = $processEnv.Contains('MYSQL_TEST_LOGIN_FILE')
  $previousLoginValue = $processEnv['MYSQL_TEST_LOGIN_FILE']
  $script:mysqlLoginFile = Join-Path $env:TEMP ('waakg-selftest-' + [guid]::NewGuid().ToString('N') + '\login-paths.cnf')
  if (Test-Path -LiteralPath $script:mysqlLoginFile) { throw 'SelfTest login path deve ser inexistente.' }
  try {
    $probe = Invoke-WithMysqlLoginIsolation {
      if ([Environment]::GetEnvironmentVariable('MYSQL_TEST_LOGIN_FILE','Process') -cne $script:mysqlLoginFile) {
        throw 'Login path temporário não foi aplicado.'
      }
      if (Test-Path -LiteralPath $script:mysqlLoginFile) { throw 'SelfTest criou um arquivo de login.' }
      'simulated'
    }
    if ($probe -cne 'simulated') { throw 'Probe de isolamento falhou.' }
    $afterSuccess = [Environment]::GetEnvironmentVariables('Process')
    if ($afterSuccess.Contains('MYSQL_TEST_LOGIN_FILE') -ne $loginWasSet -or
        ($loginWasSet -and $afterSuccess['MYSQL_TEST_LOGIN_FILE'] -cne $previousLoginValue)) {
      throw 'MYSQL_TEST_LOGIN_FILE não foi restaurada após sucesso.'
    }

    $threw = $false
    try { Invoke-WithMysqlLoginIsolation { throw 'Falha simulada de cliente.' } | Out-Null }
    catch { $threw = $true }
    $afterFailure = [Environment]::GetEnvironmentVariables('Process')
    if (-not $threw -or $afterFailure.Contains('MYSQL_TEST_LOGIN_FILE') -ne $loginWasSet -or
        ($loginWasSet -and $afterFailure['MYSQL_TEST_LOGIN_FILE'] -cne $previousLoginValue)) {
      throw 'MYSQL_TEST_LOGIN_FILE não foi restaurada após erro.'
    }
  } finally {
    $script:mysqlLoginFile = $null
    $previousLoginValue = $null
  }

  $result = Invoke-GatedBaselineFlow -Register $false -Preflight $pass -RegistrationAction $simulatedResolve
  if ($result -isnot [bool] -or $result -ne $true) { throw 'Retorno Boolean true não confirmado.' }
  if ($script:simulatedResolveCalls.Count -ne 0) { throw 'Resolve ocorreu sem switch.' }

  $null = Invoke-GatedBaselineFlow -Register $true -Preflight $pass -RegistrationAction $simulatedResolve
  if ($script:simulatedResolveCalls.Count -ne 1 -or $script:simulatedResolveCalls[0] -cne 'resolve-simulado') {
    throw 'Fluxo aprovado não chegou somente à chamada simulada.'
  }

  foreach ($rejected in @($fail,$falseReturn)) {
    $before = $script:simulatedResolveCalls.Count
    $threw = $false
    try { $null = Invoke-GatedBaselineFlow -Register $true -Preflight $rejected -RegistrationAction $simulatedResolve }
    catch { $threw = $true }
    if (-not $threw -or $script:simulatedResolveCalls.Count -ne $before) {
      throw 'Preflight reprovado alcançou resolve ou não lançou erro.'
    }
  }
  'SELFTEST=PASS; fluxo e argumentos simulados; MySQL/Prisma não invocados.'
}

if (($RegisterBaseline -and $VerifyOnly) -or ($SelfTest -and ($RegisterBaseline -or $VerifyOnly))) {
  throw 'Use somente um modo: -RegisterBaseline, -VerifyOnly ou -SelfTest.'
}
if ($SelfTest) { Invoke-SelfTests; return }
if ($RegisterBaseline -and
    (Read-Host 'Digite REGISTRAR SOMENTE O BASELINE wa_akg_homolog para confirmar autorização') -cne 'REGISTRAR SOMENTE O BASELINE wa_akg_homolog') {
  throw 'Autorização ausente; interromper.'
}
$script:work = Join-Path $env:TEMP ('waakg-resolve-' + [guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Path $script:work | Out-Null
  $script:mysqlLoginFile = Join-Path $script:work 'mysql-login-paths-disabled.cnf'
  if (Test-Path -LiteralPath $script:mysqlLoginFile) {
    throw 'MYSQL_TEST_LOGIN_FILE precisa apontar para caminho inexistente.'
  }
  if ($VerifyOnly) {
    Invoke-Postflight
    'POSTCHECK=PASS'
    return
  }

  $null = Invoke-GatedBaselineFlow -Register ([bool]$RegisterBaseline) `
    -Preflight { Assert-LabPreflight } `
    -RegistrationAction { Invoke-PrismaResolve }
  if ($RegisterBaseline) {
    Invoke-Postflight
    'REGISTRATION_AND_POSTCHECK=PASS; não repetir resolve automaticamente.'
  } else {
    'PREFLIGHT=PASS; nenhum registro solicitado.'
  }
} finally {
  Set-Location -LiteralPath $originalLocation
  if ($script:work -and (Test-Path -LiteralPath $script:work)) {
    Remove-Item -LiteralPath $script:work -Recurse -Force
  }
  $script:mysqlLoginFile = $null
}
