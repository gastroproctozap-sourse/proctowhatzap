$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT DISTINCT CAST(DATA AS date) AS D, COUNT(*) AS QTD FROM dbo.HORARIOS WHERE DATA >= '2026-12-01' GROUP BY CAST(DATA AS date) ORDER BY D"
$r = $cmd.ExecuteReader()
while ($r.Read()) { Write-Output ($r.GetValue(0).ToString('yyyy-MM-dd') + ' | ' + $r.GetValue(1)) }
$r.Close()
$c.Close()
