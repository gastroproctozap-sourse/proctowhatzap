$ErrorActionPreference = 'Stop'
$connection = New-Object System.Data.SqlClient.SqlConnection 'Server=.\SQLEXPRESS;Database=master;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
try {
 $connection.Open()
 $sql = Get-Content (Join-Path $PSScriptRoot 'setup-demo.sql') -Raw -Encoding utf8
 foreach ($batch in [regex]::Split($sql, '(?m)^GO\s*$')) {
  if ($batch.Trim()) { $command=$connection.CreateCommand(); $command.CommandText=$batch; $null=$command.ExecuteNonQuery() }
 }
 Write-Output 'Banco WhatzapClinicDemo preparado com dados fictícios.'
} finally { $connection.Dispose() }
