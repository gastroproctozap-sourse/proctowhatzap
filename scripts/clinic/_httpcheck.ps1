$urls = @('/auth/login', '/dashboard/clinic/mirror', '/api/auth/session', '/terms')
foreach ($u in $urls) {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:3030" + $u) -UseBasicParsing -TimeoutSec 120 -MaximumRedirection 0 -ErrorAction Stop
    "$u => $($r.StatusCode)"
  } catch {
    $resp = $_.Exception.Response
    if ($resp) { "$u => $([int]$resp.StatusCode)" } else { "$u => ERR $($_.Exception.Message)" }
  }
}
