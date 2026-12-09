$ErrorActionPreference = 'Stop'
$conn = New-Object System.Data.SqlClient.SqlConnection 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandTimeout = 30
$cmd.CommandText = 'SELECT MEDICOID, CRM, NOME, TIPO, SUSPENSO FROM dbo.MEDICOS ORDER BY MEDICOID'
$r = $cmd.ExecuteReader()
while ($r.Read()) {
  Write-Output ("{0} | CRM={1} | {2} | tipo={3} | susp={4}" -f $r['MEDICOID'], $r['CRM'], $r['NOME'], $r['TIPO'], $r['SUSPENSO'])
}
$r.Close()
$conn.Close()
