param([string]$Server = '.\SQLEXPRESS', [string]$Database = 'master', [string]$Sql = '')
$ErrorActionPreference = 'Stop'
$cs = "Server=$Server;Database=$Database;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5"
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandTimeout = 30
$cmd.CommandText = $Sql
$r = $cmd.ExecuteReader()
$rows = @()
while ($r.Read()) {
  $o = [ordered]@{}
  for ($i = 0; $i -lt $r.FieldCount; $i++) { $o[$r.GetName($i)] = $r.GetValue($i) }
  $rows += [pscustomobject]$o
}
$r.Close(); $conn.Close()
$rows | ConvertTo-Json -Depth 6 -Compress
