$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
# grade de HOJE por livro/contador/status: qtd, min/max HORA, MEDREAID
$cmd.CommandText = @"
SELECT LIVROID, CONTADOR, STATUS, MEDREAID, COUNT(*) AS QTD, MIN(HORA) AS HMIN, MAX(HORA) AS HMAX
FROM dbo.HORARIOS
WHERE DATA = '2026-12-07'
GROUP BY LIVROID, CONTADOR, STATUS, MEDREAID
ORDER BY LIVROID, CONTADOR, STATUS
"@
$r = $cmd.ExecuteReader()
while ($r.Read()) {
  $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }
  Write-Output ($vals -join ' | ')
}
$r.Close()
Write-Output '--- amostra linhas hoje livro 32 ---'
$cmd.CommandText = "SELECT TOP 10 LIVROID, DATA, HORA, CONTADOR, STATUS, MEDREAID, HORREQID FROM dbo.HORARIOS WHERE DATA='2026-12-07' AND LIVROID=32 ORDER BY HORA"
$r = $cmd.ExecuteReader()
while ($r.Read()) {
  $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }
  Write-Output ($vals -join ' | ')
}
$r.Close()
Write-Output '--- grade de AMANHA (2026-12-08) para comparar ---'
$cmd.CommandText = @"
SELECT LIVROID, CONTADOR, STATUS, COUNT(*) AS QTD, MIN(HORA) AS HMIN, MAX(HORA) AS HMAX
FROM dbo.HORARIOS
WHERE DATA = '2026-12-08'
GROUP BY LIVROID, CONTADOR, STATUS
ORDER BY LIVROID, CONTADOR, STATUS
"@
$r = $cmd.ExecuteReader()
while ($r.Read()) {
  $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }
  Write-Output ($vals -join ' | ')
}
$r.Close()
$c.Close()
