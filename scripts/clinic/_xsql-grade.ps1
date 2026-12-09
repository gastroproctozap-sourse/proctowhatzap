$cs = 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5'
$c = New-Object System.Data.SqlClient.SqlConnection $cs
$c.Open()
$cmd = $c.CreateCommand()
Write-Output '--- HORARIOS: horarios distintos por livro (amostra ordenada) ---'
foreach ($l in 3,17,32) {
  $cmd.CommandText = "SELECT DISTINCT HORA FROM dbo.HORARIOS WHERE LIVROID=$l AND DATA >= CAST(GETDATE() AS date) ORDER BY HORA"
  $r=$cmd.ExecuteReader(); $hs=@(); while($r.Read()){$hs+=$r.GetValue(0)}; $r.Close()
  $diffs=@(); for($i=1;$i -lt $hs.Count;$i++){$diffs+=($hs[$i]-$hs[$i-1])}
  Write-Output ("livro $l : n=" + $hs.Count + " min=" + $hs[0] + " max=" + $hs[-1] + " diffs=" + (($diffs | Select-Object -Unique) -join ','))
}
Write-Output '--- DIASEMANA em LIVROSINTERVALOS (livros 3,17,32) ---'
$cmd.CommandText = "SELECT LIVROID, DIASEMANA, CONTADOR, HORAINICIO, HORAFINAL, INTERVALO, MEDREAID, QUANTIDADE FROM dbo.LIVROSINTERVALOS WHERE LIVROID IN (3,17,32) ORDER BY LIVROID, DIASEMANA, CONTADOR"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
Write-Output '--- DATEPART weekday dos slots futuros por livro ---'
$cmd.CommandText = "SELECT LIVROID, DATEPART(WEEKDAY, DATA) wd, COUNT(DISTINCT DATA) dias, COUNT(*) slots FROM dbo.HORARIOS WHERE DATA >= CAST(GETDATE() AS date) GROUP BY LIVROID, DATEPART(WEEKDAY, DATA) ORDER BY LIVROID, wd"
$r=$cmd.ExecuteReader()
while($r.Read()){$vals=@(); for($i=0;$i -lt $r.FieldCount;$i++){$vals+=$r.GetValue($i)}; Write-Output ($vals -join ' | ')}
$r.Close()
$c.Close()
