$cs = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-Audit'
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandText = 'SELECT id FROM dbo.Slots ORDER BY id'
$r = $cmd.ExecuteReader()
$ids = @()
while ($r.Read()) { $ids += $r.GetInt32(0).ToString() }
$r.Close()
$conn.Close()
$ids | ConvertTo-Json -Compress | Out-File -Encoding utf8 'C:\whatzap\scripts\clinic\_sql-slot-ids.json'
Write-Output ("SQL Slots count: " + $ids.Count)
Write-Output ("min=" + $ids[0] + " max=" + $ids[-1])
