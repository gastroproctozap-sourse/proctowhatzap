$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT MEDICOID, CRM, NOME, TIPO, SUSPENSO, CASE WHEN SUSPENSO='S' THEN 0 ELSE 1 END AS ativo FROM dbo.MEDICOS WHERE MEDICOID IN (3,4,5,6,9,17,31,32) ORDER BY MEDICOID"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ') }
$r.Close()
Write-Output '--- MEDREAID distintos (agenda futura) ---'
$cmd.CommandText = "SELECT DISTINCT MEDREAID FROM dbo.HORARIOS WHERE DATA >= CAST(GETDATE() AS date) AND MEDREAID IS NOT NULL ORDER BY MEDREAID"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output $r.GetValue(0) }
$r.Close()
Write-Output '--- TIPO distribution ---'
$cmd.CommandText = "SELECT TIPO, COUNT(*) FROM dbo.MEDICOS GROUP BY TIPO ORDER BY 2 DESC"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output ($r.GetValue(0) + ' = ' + $r.GetValue(1)) }
$r.Close()
$c.Close()
