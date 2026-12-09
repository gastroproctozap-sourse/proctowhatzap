$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

$cs = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-P0Test'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()

# Guard-rail 0: somente o banco demo
if ($conn.Database -ne 'WhatzapClinicDemo') { $conn.Close(); throw "ABORT: banco inesperado '$($conn.Database)'" }
Write-Output "DB_OK=$($conn.Database)"

$cmd = $conn.CreateCommand()
$cmd.CommandTimeout = 15

# Guard-rail 1: slot 177
$cmd.CommandText = 'SELECT id, professionalId, service, kind, startsAt, endsAt, status FROM dbo.Slots WHERE id = 177'
$r = $cmd.ExecuteReader()
$slotFound = $false
while ($r.Read()) {
  $slotFound = $true
  Write-Output ("SLOT id={0} prof={1} svc={2} kind={3} start={4} end={5} status={6}" -f $r['id'], $r['professionalId'], $r['service'], $r['kind'], $r['startsAt'], $r['endsAt'], $r['status'])
}
$r.Close()
if (-not $slotFound) { $conn.Close(); throw "ABORT: slot 177 nao existe" }

# Guard-rail 2: paciente com documento marcador nao pode existir
$cmd.CommandText = "SELECT COUNT(*) AS n FROM dbo.Patients WHERE document = 'WA-AKG-4F93FE1F'"
$r = $cmd.ExecuteReader(); $r.Read(); $docCount = [int]$r['n']; $r.Close()
Write-Output "PATIENT_DOC_COUNT=$docCount"
if ($docCount -gt 0) { $conn.Close(); throw "ABORT: documento marcador ja existe" }

# Guard-rail 3: nenhum AppointmentRequest no slot 177
$cmd.CommandText = 'SELECT id, slotId, patientId, status FROM dbo.AppointmentRequests WHERE slotId = 177'
$r = $cmd.ExecuteReader(); $areqCount = 0
while ($r.Read()) { $areqCount++; Write-Output ("AREQ_EXISTENTE id={0} patient={1} status={2}" -f $r['id'], $r['patientId'], $r['status']) }
$r.Close()
Write-Output "AREQ_SLOT177_COUNT=$areqCount"
if ($areqCount -gt 0) { $conn.Close(); throw "ABORT: ja existe AppointmentRequest no slot 177" }

$conn.Close()
Write-Output 'PRECHECKS_OK'
