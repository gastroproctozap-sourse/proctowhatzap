$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
Write-Output '=== linhas de HOJE por livro/contador/status ==='
$cmd.CommandText = "SELECT LIVROID, CONTADOR, STATUS, COUNT(*) AS QTD, MIN(HORA) AS HMIN, MAX(HORA) AS HMAX, COUNT(DISTINCT HORREQID) AS REQS FROM dbo.HORARIOS WHERE DATA='2026-12-07' GROUP BY LIVROID, CONTADOR, STATUS ORDER BY LIVROID, CONTADOR, STATUS"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
Write-Output '=== amostra 15 linhas de hoje ==='
$cmd.CommandText = "SELECT TOP 15 LIVROID, HORA, CONTADOR, STATUS, HORREQID, MEDREAID FROM dbo.HORARIOS WHERE DATA='2026-12-07' ORDER BY LIVROID, HORA"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
Write-Output '=== qualquer ocupacao (O) nos proximos 7 dias ==='
$cmd.CommandText = "SELECT DATA, LIVROID, COUNT(*) FROM dbo.HORARIOS WHERE DATA BETWEEN '2026-12-07' AND '2026-12-14' AND STATUS='O' GROUP BY DATA, LIVROID ORDER BY DATA"
$r = $cmd.ExecuteReader()
$found=$false
while ($r.Read()) { $found=$true; Write-Output ($r.GetValue(0).ToString('yyyy-MM-dd') + ' livro ' + $r.GetValue(1) + ' = ' + $r.GetValue(2)) }
$r.Close()
if (-not $found) { Write-Output '(nenhum slot ocupado na semana)' }
$c.Close()
