$cs = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-Cleanup'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandTimeout = 30
$steps = @(
  'DROP TABLE dbo.AppointmentRequests',
  'DROP TABLE dbo.DemoProfessionalPaymentModes',
  'DROP TABLE dbo.Slots',
  'DROP TABLE dbo.Professionals'
)
foreach ($sql in $steps) {
  $cmd.CommandText = $sql
  try { $cmd.ExecuteNonQuery() | Out-Null; Write-Output "OK: $sql" }
  catch { Write-Output "FALHA: $sql -> $($_.Exception.Message)" }
}
# verificacao pos-drop
$cmd.CommandText = "SELECT name FROM sys.tables WHERE name IN ('Professionals','Slots','AppointmentRequests','DemoProfessionalPaymentModes','Patients','MEDICOS','MEDICOSESPEC','ESPECIALIDADES') ORDER BY name"
$r = $cmd.ExecuteReader()
Write-Output "=== TABELAS RESTANTES ==="
while ($r.Read()) { Write-Output ("  " + $r.GetString(0)) }
$r.Close()
$cmd.CommandText = 'SELECT (SELECT COUNT(*) FROM dbo.Patients) pats,(SELECT COUNT(*) FROM dbo.MEDICOS) medicos,(SELECT COUNT(*) FROM dbo.MEDICOSESPEC) medspec,(SELECT COUNT(*) FROM dbo.ESPECIALIDADES) espec'
$r = $cmd.ExecuteReader()
while ($r.Read()) { for ($i=0; $i -lt $r.FieldCount; $i++) { Write-Output ($r.GetName($i) + '=' + $r.GetValue($i)) } }
$r.Close()
$conn.Close()
