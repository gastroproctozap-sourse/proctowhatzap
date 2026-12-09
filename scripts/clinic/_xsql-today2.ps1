$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
Write-Output '=== DATA bruto das linhas de hoje ==='
$cmd.CommandText = "SELECT DISTINCT DATA FROM dbo.HORARIOS WHERE CAST(DATA AS date)='20261207'"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output ('DATA=[' + $r.GetValue(0) + '] tipo=' + $r.GetValue(0).GetType().Name) }
$r.Close()
Write-Output '=== hoje por livro/contador/status ==='
$cmd.CommandText = "SELECT LIVROID, CONTADOR, STATUS, COUNT(*) AS QTD, MIN(HORA) AS HMIN, MAX(HORA) AS HMAX FROM dbo.HORARIOS WHERE CAST(DATA AS date)='20261207' GROUP BY LIVROID, CONTADOR, STATUS ORDER BY LIVROID, CONTADOR, STATUS"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
Write-Output '=== slots ocupados (O) hoje ==='
$cmd.CommandText = "SELECT h.LIVROID, h.HORA, h.CONTADOR, h.HORREQID, h.MEDREAID, p.NOME, p.DDD, p.TELEFONE FROM dbo.HORARIOS h LEFT JOIN dbo.HORARIOSREQUISICAO q ON q.HORREQID=h.HORREQID LEFT JOIN dbo.PACIENTE p ON p.PACIENTEID=q.PACIENTEID WHERE CAST(h.DATA AS date)='20261207' AND h.STATUS='O' ORDER BY h.LIVROID, h.HORA"
$r = $cmd.ExecuteReader()
$found=$false
while ($r.Read()) { $found=$true; $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
if (-not $found) { Write-Output '(nenhum ocupado hoje)' }
$c.Close()
