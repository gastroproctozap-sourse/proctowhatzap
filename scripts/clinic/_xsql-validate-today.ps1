$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()

Write-Output '=== HORARIOS hoje 15:00 local (HORA=54000s) por livro ==='
$cmd.CommandText = "SELECT LIVROID, DATA, HORA, CONTADOR, STATUS, HORREQID, MEDREAID FROM dbo.HORARIOS WHERE DATA='2026-12-07' AND HORA BETWEEN 53500 AND 54500 ORDER BY LIVROID, HORA"
$r = $cmd.ExecuteReader()
$found = $false
while ($r.Read()) { $found = $true; $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
if (-not $found) { Write-Output '(nenhuma linha 14:56-15:06)' }

Write-Output '=== TODOS os slots ocupados (STATUS=O) de HOJE ==='
$cmd.CommandText = "SELECT h.LIVROID, h.DATA, h.HORA, h.CONTADOR, h.HORREQID, h.MEDREAID, p.NOME, p.DDD, p.TELEFONE FROM dbo.HORARIOS h LEFT JOIN dbo.HORARIOSREQUISICAO q ON q.HORREQID=h.HORREQID LEFT JOIN dbo.PACIENTE p ON p.PACIENTEID=q.PACIENTEID WHERE h.DATA='2026-12-07' AND h.STATUS='O' ORDER BY h.LIVROID, h.HORA"
$r = $cmd.ExecuteReader()
$found = $false
while ($r.Read()) { $found = $true; $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
if (-not $found) { Write-Output '(nenhum slot ocupado hoje)' }

Write-Output '=== slots do livro 17 hoje (Acacio) resumo ==='
$cmd.CommandText = "SELECT STATUS, COUNT(*) FROM dbo.HORARIOS WHERE DATA='2026-12-07' AND LIVROID=17 GROUP BY STATUS"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output ($r.GetValue(0) + ' = ' + $r.GetValue(1)) }
$r.Close()
$c.Close()
