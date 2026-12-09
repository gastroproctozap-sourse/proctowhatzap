$cs = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-Audit'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()

Write-Output "=== FOREIGN KEYS touching legacy tables ==="
$cmd = $conn.CreateCommand()
$cmd.CommandText = @'
SELECT fk.name AS fk_name, OBJECT_NAME(fk.parent_object_id) AS child_table, COL_NAME(fkc.parent_object_id,fkc.parent_column_id) AS child_col, OBJECT_NAME(fk.referenced_object_id) AS parent_table
FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fk.object_id=fkc.constraint_object_id
WHERE OBJECT_NAME(fk.referenced_object_id) IN ('Professionals','Slots','AppointmentRequests','DemoProfessionalPaymentModes','Patients')
   OR OBJECT_NAME(fk.parent_object_id) IN ('Professionals','Slots','AppointmentRequests','DemoProfessionalPaymentModes')
ORDER BY parent_table, child_table;
'@
$da = New-Object System.Data.SqlClient.SqlDataAdapter $cmd
$dt = New-Object System.Data.DataTable
$da.Fill($dt) | Out-Null
$dt | Format-Table -AutoSize | Out-String -Width 200

Write-Output "=== VIEWS/PROCS referencing legacy tables ==="
$cmd.CommandText = @'
SELECT o.type_desc, o.name FROM sys.objects o
WHERE o.type IN ('V','P','FN','IF','TF')
AND (OBJECT_DEFINITION(o.object_id) LIKE '%Professionals%' OR OBJECT_DEFINITION(o.object_id) LIKE '%dbo.Slots%' OR OBJECT_DEFINITION(o.object_id) LIKE '%AppointmentRequests%' OR OBJECT_DEFINITION(o.object_id) LIKE '%DemoProfessionalPaymentModes%')
'@
$reader = $cmd.ExecuteReader()
$found = $false
while ($reader.Read()) { $found = $true; Write-Output ($reader['type_desc'].ToString() + ' ' + $reader['name'].ToString()) }
$reader.Close()
if (-not $found) { Write-Output '(none)' }

Write-Output "=== ROW COUNTS ==="
$cmd.CommandText = 'SELECT (SELECT COUNT(*) FROM dbo.Professionals) profs,(SELECT COUNT(*) FROM dbo.Slots) slots,(SELECT COUNT(*) FROM dbo.AppointmentRequests) reqs,(SELECT COUNT(*) FROM dbo.DemoProfessionalPaymentModes) pay,(SELECT COUNT(*) FROM dbo.Patients) pats,(SELECT COUNT(*) FROM dbo.MEDICOS) medicos,(SELECT COUNT(*) FROM dbo.MEDICOSESPEC) medspec,(SELECT COUNT(*) FROM dbo.ESPECIALIDADES) espec'
$reader = $cmd.ExecuteReader()
while ($reader.Read()) { for ($i=0; $i -lt $reader.FieldCount; $i++) { Write-Output ($reader.GetName($i) + '=' + $reader.GetValue($i)) } }
$reader.Close()
$conn.Close()
