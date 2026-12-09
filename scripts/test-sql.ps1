try {
  $conn = New-Object System.Data.SqlClient.SqlConnection
  $conn.ConnectionString = "Server=.\\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=2"
  $conn.Open()
  $conn.Close()
  Write-Host "SQL Server: CONECTADO"
} catch {
  Write-Host "SQL Server: NÃO CONECTADO"
}
