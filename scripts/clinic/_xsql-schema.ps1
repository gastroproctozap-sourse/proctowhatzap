$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='LIVROS' ORDER BY ORDINAL_POSITION"
$r = $cmd.ExecuteReader()
Write-Output '--- LIVROS cols ---'
while ($r.Read()) { Write-Output $r.GetString(0) }
$r.Close()
$cmd.CommandText = "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME LIKE '%LIVRO%' OR TABLE_NAME LIKE '%MEDICO%' ORDER BY TABLE_NAME"
$r = $cmd.ExecuteReader()
Write-Output '--- TABLES ---'
while ($r.Read()) { Write-Output $r.GetString(0) }
$r.Close()
$c.Close()
