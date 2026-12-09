$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT LIVROID, MEDREAID, COUNT(*) AS N FROM dbo.HORARIOS WHERE DATA >= DATEADD(YEAR,-1,CAST(GETDATE() AS date)) GROUP BY LIVROID, MEDREAID ORDER BY LIVROID, N DESC"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output ("livro " + $r.GetValue(0) + " medreaid " + $r.GetValue(1) + " n=" + $r.GetValue(2)) }
$r.Close()
$cmd.CommandText = "SELECT COUNT(*) FROM dbo.HORARIOS WHERE DATA >= DATEADD(YEAR,-1,CAST(GETDATE() AS date)) AND MEDREAID IS NOT NULL"
Write-Output ("com MEDREAID: " + $cmd.ExecuteScalar())
$c.Close()
