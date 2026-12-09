$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
foreach ($t in 'LIMMEDICOS','LIVINTLIMMEDICOS') {
  $cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='$t' ORDER BY ORDINAL_POSITION"
  $r = $cmd.ExecuteReader()
  Write-Output "--- $t cols ---"
  $cols=@(); while ($r.Read()) { $cols += $r.GetString(0) }
  $r.Close()
  Write-Output ($cols -join ', ')
  $cmd.CommandText = "SELECT COUNT(*) FROM dbo.$t"
  Write-Output ("rows: " + $cmd.ExecuteScalar())
  $cmd.CommandText = "SELECT TOP 10 * FROM dbo.$t"
  $r = $cmd.ExecuteReader()
  while ($r.Read()) { $vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ') }
  $r.Close()
}
$c.Close()
