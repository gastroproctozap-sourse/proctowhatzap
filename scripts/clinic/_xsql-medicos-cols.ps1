$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='MEDICOS' ORDER BY ORDINAL_POSITION"
$r = $cmd.ExecuteReader()
$cols=@(); while ($r.Read()) { $cols += $r.GetString(0) }
$r.Close()
Write-Output ($cols -join ', ')
$c.Close()
