$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='HORARIOS' AND COLUMN_NAME='DATA'"
$r = $cmd.ExecuteReader(); while ($r.Read()) { Write-Output ("DATA_TYPE: " + $r.GetString(0)) }; $r.Close()
$cmd.CommandText = "SELECT TOP 5 DATA, LIVROID, HORA, CONTADOR, STATUS FROM dbo.HORARIOS ORDER BY DATA DESC"
$r = $cmd.ExecuteReader()
while ($r.Read()) { $vals = @(); for ($i = 0; $i -lt $r.FieldCount; $i++) { $vals += $r.GetValue($i) }; Write-Output ($vals -join ' | ') }
$r.Close()
$cmd.CommandText = "SELECT COUNT(*) FROM dbo.HORARIOS WHERE DATA >= '2026-12-01'"
Write-Output ("rows >= 2026-12-01: " + $cmd.ExecuteScalar())
$cmd.CommandText = "SELECT MIN(DATA), MAX(DATA) FROM dbo.HORARIOS WHERE DATA >= '2026-12-01'"
$r = $cmd.ExecuteReader(); while ($r.Read()) { Write-Output ("min/max: " + $r.GetValue(0) + " .. " + $r.GetValue(1)) }; $r.Close()
$c.Close()
