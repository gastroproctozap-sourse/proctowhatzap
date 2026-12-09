param([int]$Start, [int]$End)
$lines = Get-Content -Path "C:\whatzap\script.sql" -Encoding Default
$lines[($Start-1)..($End-1)] | ForEach-Object { $_ }
