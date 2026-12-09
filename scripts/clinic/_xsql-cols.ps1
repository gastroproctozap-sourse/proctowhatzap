param([string]$Tables = '')
$ErrorActionPreference = 'Stop'
$cs = "Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5"
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
foreach ($t in ($Tables -split ',')) {
  $t = $t.Trim()
  if (-not $t) { continue }
  $cmd = $conn.CreateCommand()
  $cmd.CommandTimeout = 30
  $cmd.CommandText = "SELECT c.name FROM sys.columns c WHERE c.object_id=OBJECT_ID('dbo.$t') ORDER BY c.column_id"
  $r = $cmd.ExecuteReader()
  $cols = @()
  while ($r.Read()) { $cols += $r.GetString(0) }
  $r.Close()
  Write-Output "=== $t ==="
  Write-Output ($cols -join ', ')
}
$conn.Close()
