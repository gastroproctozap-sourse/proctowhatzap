$ErrorActionPreference = 'Continue'
try {
  $r = Invoke-WebRequest -Uri 'http://localhost:3030/' -UseBasicParsing -TimeoutSec 90
  Write-Output "HTTP $($r.StatusCode)"
} catch {
  Write-Output "HTTP_FAIL $($_.Exception.Message)"
}
$conn = Get-NetTCPConnection -LocalPort 3030 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) { Write-Output "LISTENER_PID $($conn.OwningProcess)" } else { Write-Output "NO_LISTENER" }
