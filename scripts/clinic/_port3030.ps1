Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*next-server-bootstrap*' -or $_.CommandLine -like '*next/dist/bin*' -or $_.CommandLine -like '*next dev*' } | Select-Object ProcessId,CreationDate,CommandLine | Format-List
Get-NetTCPConnection -LocalPort 3030 -State Listen -ErrorAction SilentlyContinue | Select-Object LocalAddress,OwningProcess
