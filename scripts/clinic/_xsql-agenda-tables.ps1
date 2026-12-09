$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
foreach ($t in 'HORARIOSREQUISICAO','HORARIOS','HORARIOSMEDICOS','AGENDA') {
  $cmd.CommandText = "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='$t' ORDER BY ORDINAL_POSITION"
  try {
    $r = $cmd.ExecuteReader()
    $cols=@(); while ($r.Read()) { $cols += $r.GetString(0) }
    $r.Close()
    Write-Output "--- $t ---"; Write-Output ($cols -join ', ')
  } catch { Write-Output "--- $t ERRO: $($_.Exception.Message)" }
}
$cmd.CommandText = "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME LIKE '%AGENDA%' OR TABLE_NAME LIKE '%HORARIO%' ORDER BY TABLE_NAME"
$r = $cmd.ExecuteReader()
Write-Output '--- TABELAS agenda/horario ---'
while ($r.Read()) { Write-Output $r.GetString(0) }
$r.Close()
$c.Close()
