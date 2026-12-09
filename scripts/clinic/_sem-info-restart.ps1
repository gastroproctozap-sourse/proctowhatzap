$ErrorActionPreference = 'Continue'
$conn = Get-NetTCPConnection -LocalPort 3030 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
  Write-Output "OLD_PID $($conn.OwningProcess)"
  Stop-Process -Id $conn.OwningProcess -Force
  Write-Output 'KILLED'
} else { Write-Output 'NO_LISTENER' }
Start-Sleep -Seconds 2
$node = 'C:\Program Files\nodejs\node.exe'
$out = 'C:\whatzap\logs\sem-info-restart.log'
$err = 'C:\whatzap\logs\sem-info-restart.err.log'
$p = Start-Process -FilePath $node -ArgumentList '--import','tsx','scripts/next-server-bootstrap.mjs','development' -WorkingDirectory 'C:\whatzap' -RedirectStandardOutput $out -RedirectStandardError $err -PassThru -WindowStyle Hidden
Write-Output "NEW_PID $($p.Id)"
