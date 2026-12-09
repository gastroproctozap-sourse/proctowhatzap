$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
foreach ($t in 'LIVROSINTERVALOS','PROCEDIMENTOS','ESPECIALIDADES','MEDICOSESPEC') {
  $cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='$t' ORDER BY ORDINAL_POSITION"
  $r = $cmd.ExecuteReader(); $cols=@(); while($r.Read()){$cols+=$r.GetString(0)}; $r.Close()
  Write-Output "--- $t ---"; Write-Output ($cols -join ', ')
  $cmd.CommandText = "SELECT COUNT(*) FROM dbo.$t"
  Write-Output ("rows: " + $cmd.ExecuteScalar())
}
Write-Output '--- MEDICOSESPEC dos medicos com agenda (4,5,9) ---'
$cmd.CommandText = "SELECT m.MEDICOID, m.NOME, ms.ESPECID, e.DESCRICAO, ms.PADRAO FROM dbo.MEDICOSESPEC ms JOIN dbo.MEDICOS m ON m.MEDICOID=ms.MEDICOID LEFT JOIN dbo.ESPECIALIDADES e ON e.ESPECID=ms.ESPECID WHERE ms.MEDICOID IN (4,5,9) ORDER BY ms.MEDICOID, ms.PADRAO DESC"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
$c.Close()
