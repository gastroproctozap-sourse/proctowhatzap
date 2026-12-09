try {
  $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3030/' -UseBasicParsing -TimeoutSec 20
  Write-Output ("HTTP " + $r.StatusCode)
} catch {
  Write-Output ("ERR: " + $_.Exception.Message)
}
