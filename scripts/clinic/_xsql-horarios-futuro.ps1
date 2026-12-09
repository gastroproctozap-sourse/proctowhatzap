$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT LIVROID, CONTADOR, COUNT(*) N, MIN(HORA) hmin, MAX(HORA) hmax, COUNT(DISTINCT HORA) dh FROM dbo.HORARIOS WHERE DATA >= CAST(GETDATE() AS date) GROUP BY LIVROID, CONTADOR ORDER BY LIVROID, CONTADOR"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ') }
$r.Close()
Write-Output '--- duplicatas exatas futuro (livro,data,hora,contador) ---'
$cmd.CommandText = "SELECT LIVROID, DATA, HORA, CONTADOR, COUNT(*) N FROM dbo.HORARIOS WHERE DATA >= CAST(GETDATE() AS date) GROUP BY LIVROID, DATA, HORA, CONTADOR HAVING COUNT(*)>1"
$r = $cmd.ExecuteReader()
$dup=0; while ($r.Read()) { $dup++; if($dup -le 10){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')} }
$r.Close(); Write-Output "total grupos duplicados: $dup"
Write-Output '--- MEDREAID por livro futuro ---'
$cmd.CommandText = "SELECT LIVROID, MEDREAID, COUNT(*) N FROM dbo.HORARIOS WHERE DATA >= CAST(GETDATE() AS date) GROUP BY LIVROID, MEDREAID ORDER BY LIVROID"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ') }
$r.Close()
$c.Close()
