$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
# Exportação somente-leitura do XClinic (banco xsql) para a agenda espelhada.
# Saída: JSON único com todos os conjuntos necessários à sincronização.
# Origem configurável: CLINIC_SQLSERVER_CS aponta para o banco oficial quando
# liberado. Sem a variável, usa o banco xsql de homologação (somente leitura).
$cs = if ($env:CLINIC_SQLSERVER_CS) { $env:CLINIC_SQLSERVER_CS } else { 'Server=.\SQLEXPRESS;Database=xsql;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=5;Application Name=WA-AKG-SyncExport' }
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$cmd = $conn.CreateCommand()
$cmd.CommandTimeout = 30
function Q([string]$sql) {
  $cmd.CommandText = $sql
  $r = $cmd.ExecuteReader()
  $rows = @()
  while ($r.Read()) {
    $o = [ordered]@{}
    for ($i = 0; $i -lt $r.FieldCount; $i++) {
      $v = $r.GetValue($i)
      if ($v -is [DateTimeOffset]) { $v = $v.UtcDateTime.ToString('o') }
      elseif ($v -is [DateTime]) { $v = $v.ToString('o') }
      elseif ($v -is [bool]) { $v = [bool]$v }
      elseif ($v -is [string]) { $v = $v.Trim() }
      $o[$r.GetName($i)] = $v
    }
    $rows += [pscustomobject]$o
  }
  $r.Close()
  return ,$rows
}
$result = [ordered]@{
  exportedAt = (Get-Date).ToUniversalTime().ToString('o')
  database   = $conn.Database
  # xsql TEM especialidades e vínculos médico×especialidade
  # populados (ESPECIALIDADES=8, MEDICOSESPEC=52 em 12/2026) — o
  # comentário anterior estava desatualizado. PADRAO 'T'/'F' é
  # convertido para 'S'/'N' (mesma convenção dos fixtures WA_AKG).
  specialties   = Q "SELECT ESPECID, DESCRICAO, CAST(1 AS bit) AS ativo, CAST(0 AS bit) AS fixtureOnly FROM dbo.ESPECIALIDADES"
  # Somente médicos com agenda na janela sincronizada (HORARIOS.MEDREAID):
  # o cadastro MEDICOS tem ~3.300 registros majoritariamente inativos e
  # nomes duplicados (pares TIPO A/S) — sincronizar todos inflava o
  # catálogo e gerava oferta ambígua. MEDREAID aponta para o registro
  # oficial (TIPO='A') de cada agenda.
  medicos       = Q "SELECT MEDICOID, CRM, NOME, TIPO, CASE WHEN SUSPENSO='S' THEN 0 ELSE 1 END AS ativo, CAST(0 AS bit) AS fixtureOnly FROM dbo.MEDICOS WHERE MEDICOID IN (SELECT DISTINCT MEDREAID FROM dbo.HORARIOS WHERE MEDREAID IS NOT NULL AND DATA >= DATEADD(YEAR,-1,CAST(GETDATE() AS date)))"
  medicoSpec    = Q "SELECT MEDICOID, ESPECID, CASE WHEN PADRAO='T' THEN 'S' ELSE 'N' END AS PADRAO, CAST(0 AS bit) AS fixtureOnly FROM dbo.MEDICOSESPEC"
  convenios     = Q "SELECT CONVENIOID, CONVENIOCOD, DESCRICAO, CASE WHEN SUSPENSO='S' THEN 0 ELSE 1 END AS ativo, CAST(0 AS bit) AS fixtureOnly FROM dbo.CONVENIOS"
  convenioPlanos= @()
  procedimentos = @()
  # Agenda real do XClinic: livros + vínculo livro↔médico + grade + slots.
  livros        = Q "SELECT LIVROID, DESCRICAO, UNIDADEID, PERIODOUTILIZACAO FROM dbo.LIVROS"
  livroMedicos  = Q "SELECT DISTINCT LIVROID, MEDICOID FROM dbo.LIVINTLIMMEDICOS"
  livroIntervalos = Q "SELECT LIVROID, CONTADOR, INTERVALO FROM dbo.LIVROSINTERVALOS"
  # Janela de 1 ano para trás + futuro: HORARIOS acumula décadas de
  # histórico (400k+ linhas em 2026) que não interessam ao espelho —
  # sem o filtro a exportação excede o timeout e o sync falha inteiro.
  # MEDREAID = médico dono do horário (FK lógica por linha — mais
  # confiável que LIVINTLIMMEDICOS, que só cobre o livro 1 e está
  # desatualizado desde 2013).
  # MOTIVOBLOQUEIO/observbloq: observação do horário — a recepção pode
  # gravar o protocolo WA-AKG-* para vínculo explícito com a solicitação.
  horarios      = Q "SELECT LIVROID, DATA, HORA, CONTADOR, STATUS, HORREQID, MEDREAID, MOTIVOBLOQUEIO, observbloq FROM dbo.HORARIOS WHERE DATA >= DATEADD(YEAR,-1,CAST(GETDATE() AS date))"
  # Agendamentos oficiais: HORARIOS ocupados (HORREQID preenchido) →
  # HORARIOSREQUISICAO → PACIENTE. Janela de 2 anos para não importar
  # histórico infinito; paciente excluído (EXCLUIDO='S') não entra.
  appointments  = Q "SELECT h.LIVROID, CONVERT(varchar(10),h.DATA,120) AS DATA, h.HORA, h.CONTADOR, h.STATUS, h.HORREQID, p.PACIENTEID, p.UNIDADEID, p.NOME, p.DOCUMENTO, p.DDD, p.TELEFONE, CONVERT(varchar(10),p.DATANASC,120) AS DATANASC FROM dbo.HORARIOS h INNER JOIN dbo.HORARIOSREQUISICAO q ON q.HORREQID = h.HORREQID INNER JOIN dbo.PACIENTE p ON p.PACIENTEID = q.PACIENTEID WHERE h.HORREQID IS NOT NULL AND h.DATA >= DATEADD(YEAR,-2,CAST(GETDATE() AS date)) AND ISNULL(p.EXCLUIDO,'F') <> 'S'"
  # patients/appointmentRequests (demo) fora do escopo da Fase 3.2.
  patients      = @()
  appointmentRequests = @()
}
$conn.Close()
[Console]::Write(($result | ConvertTo-Json -Depth 6 -Compress))
