$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandText = "SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='HORARIOS' ORDER BY ORDINAL_POSITION"
$r = $cmd.ExecuteReader()
while ($r.Read()) { '{0,-20} {1,-15} len={2} null={3}' -f $r['COLUMN_NAME'], $r['DATA_TYPE'], $r['CHARACTER_MAXIMUM_LENGTH'], $r['IS_NULLABLE'] }
$r.Close()
# amostra de OBS preenchidas
$cmd2 = $conn.CreateCommand()
$cmd2.CommandText = "SELECT TOP 5 OBS FROM dbo.HORARIOS WHERE OBS IS NOT NULL AND LTRIM(RTRIM(OBS)) <> '' ORDER BY DATA DESC"
try {
  $r2 = $cmd2.ExecuteReader()
  while ($r2.Read()) { 'OBS> ' + $r2['OBS'] }
  $r2.Close()
} catch { 'OBS query failed: ' + $_.Exception.Message }
$conn.Close()
