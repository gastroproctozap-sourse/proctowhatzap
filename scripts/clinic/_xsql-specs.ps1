$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
foreach ($t in 'HORARIOSEXAMES','MEDICOSESPEC','ESPECIALIDADES','LIVROSINTERVALOS','LIVROSINTERVALOSEXAMES') {
  $cmd.CommandText = "SELECT COUNT(*) FROM dbo.$t"
  try { Write-Output "$t = $($cmd.ExecuteScalar())" } catch { Write-Output "$t ERRO" }
}
Write-Output '--- MEDICOSESPEC cols+rows ---'
$cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='MEDICOSESPEC' ORDER BY ORDINAL_POSITION"
$r=$cmd.ExecuteReader(); $cols=@(); while($r.Read()){$cols+=$r.GetString(0)}; $r.Close()
Write-Output ($cols -join ', ')
$cmd.CommandText = "SELECT TOP 20 * FROM dbo.MEDICOSESPEC"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
Write-Output '--- ESPECIALIDADES sample ---'
$cmd.CommandText = "SELECT TOP 20 * FROM dbo.ESPECIALIDADES"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
Write-Output '--- LIVROSINTERVALOS ---'
$cmd.CommandText = "SELECT * FROM dbo.LIVROSINTERVALOS"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
$c.Close()
