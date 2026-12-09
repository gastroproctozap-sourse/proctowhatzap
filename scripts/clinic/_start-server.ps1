$env:WA_AKG_SCHEDULER_ENABLED='true'
Start-Process -FilePath 'node' -ArgumentList '--import','tsx','scripts/next-server-bootstrap.mjs','development' -WorkingDirectory 'C:\whatzap' -RedirectStandardOutput 'C:\whatzap\logs\semval-restart.log' -RedirectStandardError 'C:\whatzap\logs\semval-restart.err.log' -WindowStyle Hidden
Start-Sleep -Seconds 8
Get-NetTCPConnection -LocalPort 3030 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 LocalAddress,OwningProcess
