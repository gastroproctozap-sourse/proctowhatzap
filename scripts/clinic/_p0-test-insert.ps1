$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

$cs = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-P0Test'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()

if ($conn.Database -ne 'WhatzapClinicDemo') { $conn.Close(); throw "ABORT: banco inesperado '$($conn.Database)'" }

$tx = $conn.BeginTransaction()
$patientId = $null
$areqId = $null

try {
    $cmd = $conn.CreateCommand()
    $cmd.Transaction = $tx
    $cmd.CommandTimeout = 15

    # Re-check dentro da transacao (evita race entre precheck e escrita)
    $cmd.CommandText = "SELECT COUNT(*) AS n FROM dbo.Patients WHERE document = @doc"
    $p = $cmd.Parameters.Add('@doc', [Data.SqlDbType]::VarChar, 20); $p.Value = 'WA-AKG-4F93FE1F'
    $r = $cmd.ExecuteReader(); $r.Read(); $docCount = [int]$r['n']; $r.Close()
    if ($docCount -gt 0) { throw "ABORT: documento marcador ja existe" }

    $cmd.Parameters.Clear()
    $cmd.CommandText = 'SELECT COUNT(*) AS n FROM dbo.AppointmentRequests WHERE slotId = 177'
    $r = $cmd.ExecuteReader(); $r.Read(); $areqCount = [int]$r['n']; $r.Close()
    if ($areqCount -gt 0) { throw "ABORT: AppointmentRequest ja existe no slot 177" }

    $cmd.Parameters.Clear()
    $cmd.CommandText = 'SELECT status FROM dbo.Slots WITH (UPDLOCK, HOLDLOCK) WHERE id = 177'
    $r = $cmd.ExecuteReader(); $r.Read()
    $slotStatus = [string]$r['status']; $r.Close()
    if ($slotStatus -ne 'AVAILABLE') { throw "ABORT: slot 177 status inesperado '$slotStatus'" }

    # 1) Paciente demo com documento marcador de protocolo (birthDate NULL)
    $cmd.Parameters.Clear()
    $cmd.CommandText = @"
INSERT dbo.Patients(name, document, phone, birthDate)
VALUES (@name, @doc, @phone, NULL);
SELECT CAST(SCOPE_IDENTITY() AS int) AS patientId;
"@
    $p = $cmd.Parameters.Add('@name', [Data.SqlDbType]::NVarChar, 120); $p.Value = 'Ivo Moises da Silva Pereira'
    $p = $cmd.Parameters.Add('@doc', [Data.SqlDbType]::VarChar, 20); $p.Value = 'WA-AKG-4F93FE1F'
    $p = $cmd.Parameters.Add('@phone', [Data.SqlDbType]::VarChar, 25); $p.Value = '559196324825'
    $r = $cmd.ExecuteReader(); $r.Read(); $patientId = [int]$r['patientId']; $r.Close()
    Write-Output "PATIENT_ID=$patientId"

    # 2) Agendamento oficial CONFIRMED no slot 177
    $cmd.Parameters.Clear()
    $cmd.CommandText = @"
INSERT dbo.AppointmentRequests(slotId, patientId, status, requestedBy, confirmedBy, confirmedAt, confirmationNote)
VALUES (177, @pid, 'CONFIRMED', @requestedBy, @confirmedBy, SYSDATETIMEOFFSET(), @note);
SELECT CAST(SCOPE_IDENTITY() AS int) AS areqId;
"@
    $p = $cmd.Parameters.Add('@pid', [Data.SqlDbType]::Int); $p.Value = $patientId
    $p = $cmd.Parameters.Add('@requestedBy', [Data.SqlDbType]::NVarChar, 150); $p.Value = 'WA-AKG test 4F93FE1F'
    $p = $cmd.Parameters.Add('@confirmedBy', [Data.SqlDbType]::NVarChar, 150); $p.Value = 'WA-AKG test'
    $p = $cmd.Parameters.Add('@note', [Data.SqlDbType]::NVarChar, 500); $p.Value = 'Teste controlado protocolo WA-AKG-4F93FE1F'
    $r = $cmd.ExecuteReader(); $r.Read(); $areqId = [int]$r['areqId']; $r.Close()
    Write-Output "AREQ_ID=$areqId"

    # 3) Consistencia: slot passa a BOOKED (agendamento oficial confirmado ocupa o horario)
    $cmd.Parameters.Clear()
    $cmd.CommandText = "UPDATE dbo.Slots SET status = 'BOOKED' WHERE id = 177 AND status = 'AVAILABLE'"
    $affected = $cmd.ExecuteNonQuery()
    Write-Output "SLOT_BOOKED_ROWS=$affected"
    if ($affected -ne 1) { throw "ABORT: slot 177 nao foi marcado BOOKED" }

    $tx.Commit()
    Write-Output 'TX_COMMITTED'
} catch {
    $tx.Rollback()
    Write-Output ("TX_ROLLED_BACK: " + $_.Exception.Message)
    throw
} finally {
    $conn.Close()
}

Write-Output "RESULT patientId=$patientId areqId=$areqId"
