$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
function Test-ValidCpf([string]$value) {
 $digits = $value -replace '[^0-9]', ''
 if ($digits.Length -ne 11 -or $digits -match '^([0-9])\1{10}$') { return $false }
 for ($length = 9; $length -le 10; $length++) {
  $sum = 0
  for ($index = 0; $index -lt $length; $index++) {
   $sum += [int]::Parse($digits.Substring($index, 1)) * ($length + 1 - $index)
  }
  $check = ($sum * 10) % 11
  if ($check -eq 10) { $check = 0 }
  if ($check -ne [int]::Parse($digits.Substring($length, 1))) { return $false }
 }
 return $true
}
$cpfDigits = ''
if ($payload.action -eq 'identify' -and $null -ne $payload.cpf -and [string]$payload.cpf -ne '') {
 $cpfInput = [string]$payload.cpf
 if ($cpfInput -notmatch '^[0-9.\-\s]+$') {
  [Console]::Write('{"outcome":"not_found"}')
  exit 0
 }
 $cpfDigits = $cpfInput -replace '[^0-9]', ''
 if (-not (Test-ValidCpf $cpfDigits)) {
  [Console]::Write('{"outcome":"not_found"}')
  exit 0
 }
}
# This adapter is deliberately restricted to the isolated demo database.
$connection = New-Object System.Data.SqlClient.SqlConnection
$connection.ConnectionString = 'Server=.\SQLEXPRESS;Database=WhatzapClinicDemo;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WhatzapClinicDemo'
try {
 $connection.Open()
 $cmd = $connection.CreateCommand()
 $cmd.CommandTimeout = 15
 foreach ($key in @('q','phone','fullName','birthDate','cpf','date','professionalId','kind','slotId','patientId','requestId','actor','note','specialty','professional','service','payor','paymentMode')) {
  $value = $payload.$key
  if ($null -eq $value) { $value = '' }
  if ($key -eq 'cpf' -and $payload.action -eq 'identify') { $value = $cpfDigits }
  $null = $cmd.Parameters.AddWithValue('@'+$key, [string]$value)
 }
 switch ($payload.action) {
  'identify' {
   $cmd.CommandText = @'
DECLARE @query nvarchar(max);
IF @phone='' AND @fullName='' AND @cpf='' BEGIN SELECT '{"outcome":"not_found"}'; RETURN; END;
IF @birthDate<>'' AND COL_LENGTH('dbo.Patients','birthDate') IS NULL
BEGIN SELECT '{"outcome":"technical_error"}'; RETURN; END;
SET @query=N'
DECLARE @matches int;
SELECT @matches=COUNT(*) FROM (
 SELECT TOP(2) id FROM dbo.Patients
 CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(phone,''+'',''''),'' '',''''),''-'',''''),''('',''''), '')'','''') AS digits) n
 CROSS APPLY (SELECT REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LTRIM(RTRIM(document)),''.'',''''),''-'',''''),''/'',''''),'' '',''''),CHAR(9),'''') AS digits) d
 WHERE (@phone='''' OR (LEN(@phone)>=12 AND (CASE WHEN LEN(n.digits) IN(10,11) THEN ''55''+n.digits ELSE n.digits END)=@phone))
 AND (@fullName='''' OR (LEN(@fullName)>=4 AND LTRIM(RTRIM(name)) COLLATE Latin1_General_100_CI_AI = @fullName COLLATE Latin1_General_100_CI_AI))
 AND (@cpf='''' OR d.digits=@cpf)';
IF COL_LENGTH('dbo.Patients','birthDate') IS NOT NULL
 SET @query += N' AND (@birthDate='''' OR birthDate=TRY_CONVERT(date,@birthDate))';
SET @query += N'
) limited;
SELECT CASE WHEN @matches=0 THEN ''not_found'' WHEN @matches=1 THEN ''candidate'' ELSE ''multiple'' END AS outcome FOR JSON PATH,WITHOUT_ARRAY_WRAPPER;';
EXEC sys.sp_executesql @query, N'@phone varchar(25), @fullName nvarchar(120), @birthDate varchar(25), @cpf varchar(11)', @phone, @fullName, @birthDate, @cpf;
'@
  }
  # Ações de agenda legada (availability/overview/slotsPorEspecialidade/
  # request/confirm/cancel) removidas: as tabelas dbo.Professionals,
  # dbo.Slots, dbo.AppointmentRequests e dbo.DemoProfessionalPaymentModes
  # foram eliminadas. Permanecem apenas ações sobre dbo.Patients e o
  # cadastro oficial XClinic-style (MEDICOS/ESPECIALIDADES/CONVENIOS).
  'patients' {
   $cmd.CommandText = "SELECT TOP(30) id,name,document,phone FROM dbo.Patients WHERE LEN(@q)>=2 AND (CHARINDEX(@q,name)>0 OR CHARINDEX(@q,document)>0 OR CHARINDEX(@q,phone)>0) ORDER BY name FOR JSON PATH"
  }
  'especialidades' {
   $cmd.CommandText = "SELECT ESPECID id,DESCRICAO descricao FROM dbo.ESPECIALIDADES WHERE ativo=1 AND fixtureOnly=1 ORDER BY DESCRICAO FOR JSON PATH"
  }
  'medicosPorEspecialidade' {
   $cmd.CommandText = @'
SELECT m.MEDICOID id,m.NOME nome,e.DESCRICAO especialidade
FROM dbo.MEDICOSESPEC ms
JOIN dbo.MEDICOS m ON m.MEDICOID=ms.MEDICOID
JOIN dbo.ESPECIALIDADES e ON e.ESPECID=ms.ESPECID
WHERE m.ativo=1 AND e.ativo=1
AND (@specialty='' OR e.DESCRICAO COLLATE Latin1_General_100_CI_AI LIKE N'%'+@specialty+N'%' COLLATE Latin1_General_100_CI_AI)
ORDER BY e.DESCRICAO,m.NOME
FOR JSON PATH
'@
  }
  'convenios' {
   $cmd.CommandText = "SELECT CONVENIOID id,DESCRICAO nome FROM dbo.CONVENIOS WHERE ativo=1 AND fixtureOnly=1 ORDER BY DESCRICAO FOR JSON PATH"
  }
  'verifyPatient' {
   $cmd.CommandText = "SELECT CASE WHEN EXISTS(SELECT 1 FROM dbo.Patients WHERE id=TRY_CONVERT(int,@patientId)) THEN '{`"exists`":true}' ELSE '{`"exists`":false}' END"
  }
  default { throw 'Ação inválida.' }
 }
 $reader = $cmd.ExecuteReader()
 $json = New-Object Text.StringBuilder
 while ($reader.Read()) { $null=$json.Append($reader.GetString(0)) }
 $reader.Close()
 if ($json.Length -eq 0) { [Console]::Write('[]') } else { [Console]::Write($json.ToString()) }
} catch {
 $exception = $_.Exception
 while ($exception.InnerException) { $exception=$exception.InnerException }
 $conflict = ($exception -is [System.Data.SqlClient.SqlException]) -and ($exception.Number -eq 51000 -or $exception.Number -eq 2601)
 $message = if ($conflict) { $exception.Message } else { 'Não foi possível consultar o SQL Server demo.' }
 [Console]::Write((@{error=$message;conflict=$conflict} | ConvertTo-Json -Compress))
 exit 1
} finally { $connection.Dispose() }
