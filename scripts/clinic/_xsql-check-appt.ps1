$conn = New-Object System.Data.SqlClient.SqlConnection("Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True")
$conn.Open()
function Q($sql) {
  $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql; $cmd.CommandTimeout = 60
  $da = New-Object System.Data.SqlClient.SqlDataAdapter($cmd)
  $dt = New-Object System.Data.DataTable; [void]$da.Fill($dt); return $dt
}
Write-Output "=== Slots ocupados (O) hoje ==="
Q "SELECT h.LIVROID, CONVERT(varchar(10),h.DATA,120) AS DATA, h.HORA, h.CONTADOR, h.STATUS, h.HORREQID, p.NOME, p.DOCUMENTO, p.DDD, p.TELEFONE FROM dbo.HORARIOS h LEFT JOIN dbo.HORARIOSREQUISICAO q ON q.HORREQID = h.HORREQID LEFT JOIN dbo.PACIENTE p ON p.PACIENTEID = q.PACIENTEID WHERE h.DATA = CAST(GETDATE() AS date) AND h.STATUS = 'O' ORDER BY h.LIVROID, h.HORA" | Format-Table -AutoSize | Out-String -Width 250
Write-Output "=== Slot 17:40 de hoje (livro 17) ==="
Q "SELECT h.LIVROID, CONVERT(varchar(10),h.DATA,120) AS DATA, h.HORA, h.CONTADOR, h.STATUS, h.HORREQID FROM dbo.HORARIOS h WHERE h.DATA = CAST(GETDATE() AS date) AND h.LIVROID = 17 AND h.HORA BETWEEN 61200 AND 66000 ORDER BY h.HORA" | Format-Table -AutoSize | Out-String -Width 250
$conn.Close()
