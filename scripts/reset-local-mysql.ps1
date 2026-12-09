$ErrorActionPreference = 'Stop'
$rootDir = 'C:\whatzap'
$mysqlBin = 'C:\Program Files\MySQL\MySQL Server 8.0\bin'
$initPath = Join-Path $rootDir '.env.mysql-init.sql'
$resultPath = Join-Path $rootDir 'logs\mysql-reset-result.txt'
New-Item -ItemType Directory -Force (Join-Path $rootDir 'logs') | Out-Null
$serverProcess = $null
$stopped = $false
try {
    $randomBytes = New-Object byte[] 24
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($randomBytes)
    $rootPassword = [BitConverter]::ToString($randomBytes).Replace('-', '')
    $rng.GetBytes($randomBytes)
    $appPassword = [BitConverter]::ToString($randomBytes).Replace('-', '')
    [IO.File]::WriteAllText((Join-Path $rootDir '.env.mysql-admin'), "MYSQL_ROOT_USER=root`r`nMYSQL_ROOT_PASSWORD=$rootPassword`r`n")
    $sql = "ALTER USER 'root'@'localhost' IDENTIFIED BY '$rootPassword';`nCREATE DATABASE IF NOT EXISTS whatzap CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`nCREATE USER IF NOT EXISTS 'whatzap_app'@'localhost' IDENTIFIED BY '$appPassword';`nALTER USER 'whatzap_app'@'localhost' IDENTIFIED BY '$appPassword';`nGRANT ALL PRIVILEGES ON whatzap.* TO 'whatzap_app'@'localhost';`n"
    [IO.File]::WriteAllText($initPath, $sql)
    Stop-Service MySQL80
    $stopped = $true
    $serverProcess = Start-Process -FilePath (Join-Path $mysqlBin 'mysqld.exe') -ArgumentList '--defaults-file="C:\ProgramData\MySQL\MySQL Server 8.0\my.ini"', '--init-file=C:\whatzap\.env.mysql-init.sql', '--console' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $rootDir 'logs\mysql-reset.stdout.log') -RedirectStandardError (Join-Path $rootDir 'logs\mysql-reset.stderr.log')
    $env:MYSQL_PWD = $rootPassword
    $ready = $false
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        Start-Sleep -Seconds 1
        $ErrorActionPreference = 'Continue'
        & (Join-Path $mysqlBin 'mysql.exe') --user=root --host=127.0.0.1 --connect-timeout=2 --execute='SELECT 1' 2>$null | Out-Null
        $mysqlExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($mysqlExit -eq 0) { $ready = $true; break }
        if ($serverProcess.HasExited) { throw 'O MySQL encerrou durante a recuperação. Consulte logs/mysql-reset.stderr.log.' }
    }
    if (!$ready) { throw 'O MySQL não respondeu após a redefinição.' }
    $envFile = Join-Path $rootDir '.env'
    $config = [IO.File]::ReadAllText($envFile)
    $config = [regex]::Replace($config, '(?m)^DATABASE_URL=.*$', ('DATABASE_URL="mysql://whatzap_app:' + $appPassword + '@127.0.0.1:3306/whatzap"'))
    [IO.File]::WriteAllText($envFile, $config, (New-Object Text.UTF8Encoding($false)))
    'SUCCESS: senha redefinida, banco whatzap e usuário whatzap_app configurados.' | Set-Content $resultPath
} catch {
    ('ERROR: ' + $_.Exception.Message) | Set-Content $resultPath
} finally {
    if ($serverProcess -and !$serverProcess.HasExited) {
        & (Join-Path $mysqlBin 'mysqladmin.exe') --user=root --host=127.0.0.1 shutdown 2>$null
        $serverProcess.WaitForExit(15000) | Out-Null
    }
    Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue
    if ($stopped -and (!$serverProcess -or $serverProcess.HasExited)) { Start-Service MySQL80 }
    if (Test-Path -LiteralPath $initPath) { Remove-Item -LiteralPath $initPath }
}
