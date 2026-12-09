$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
$cmd.CommandText = "SELECT * FROM dbo.LIVROS WHERE LIVROID IN (3,17,32)"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
Write-Output '--- LIVROS cols ---'
$cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='LIVROS' ORDER BY ORDINAL_POSITION"
$r=$cmd.ExecuteReader(); $cols=@(); while($r.Read()){$cols+=$r.GetString(0)}; $r.Close()
Write-Output ($cols -join ', ')
$c.Close()
