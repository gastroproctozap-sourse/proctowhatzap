-- WA-AKG — ADAPTAÇÃO DO WHATZAPCLINICDEMO AO MODELO XCLINIC
-- Versão simplificada baseada nas especificações fornecidas
-- Estruturas XClinic mapeadas para o demo: ESPECIALIDADES, MEDICOS, MEDICOSESPEC, CONVENIOS, CONVENIOSPLANOS

IF DB_NAME() <> N'WhatzapClinicDemo'
    THROW 51001, N'Fixture recusado: execute somente no banco WhatzapClinicDemo.', 1;

SET XACT_ABORT ON;

BEGIN TRY
    BEGIN TRANSACTION;

    -- 1. TABELA ESPECIALIDADES (XClinic)
    IF OBJECT_ID(N'dbo.ESPECIALIDADES', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.ESPECIALIDADES (
            ESPECID int IDENTITY PRIMARY KEY,
            DESCRICAO varchar(30) NOT NULL,
            -- Campos adicionais para demo (não existem no XClinic original)
            ativo bit NOT NULL DEFAULT 1,
            fixtureOnly bit NOT NULL DEFAULT 1
        );
        PRINT 'Tabela ESPECIALIDADES criada (XClinic).';
    END

    -- 2. TABELA MEDICOS (XClinic)
    IF OBJECT_ID(N'dbo.MEDICOS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.MEDICOS (
            MEDICOID int IDENTITY PRIMARY KEY,
            CRM varchar(12) NOT NULL,
            NOME varchar(70) NOT NULL,
            TIPO char(1) NOT NULL,
            -- Campos simplificados (XClinic tem muitos mais)
            ativo bit NOT NULL DEFAULT 1,
            fixtureOnly bit NOT NULL DEFAULT 1,
            CONSTRAINT CK_MEDICOS_crm CHECK (CRM LIKE 'DEMO_%')
        );
        PRINT 'Tabela MEDICOS criada (XClinic).';
    END

    -- 3. TABELA MEDICOSESPEC (XClinic - relacionamento médico-especialidade)
    IF OBJECT_ID(N'dbo.MEDICOSESPEC', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.MEDICOSESPEC (
            MEDICOID int NOT NULL,
            ESPECID int NOT NULL,
            PADRAO char(1) NOT NULL DEFAULT 'S',
            fixtureOnly bit NOT NULL DEFAULT 1,
            CONSTRAINT FK_MEDICOSESPEC_medico FOREIGN KEY (MEDICOID) REFERENCES dbo.MEDICOS(MEDICOID),
            CONSTRAINT FK_MEDICOSESPEC_especialidade FOREIGN KEY (ESPECID) REFERENCES dbo.ESPECIALIDADES(ESPECID),
            CONSTRAINT PK_MEDICOSESPEC PRIMARY KEY (MEDICOID, ESPECID)
        );
        PRINT 'Tabela MEDICOSESPEC criada (XClinic).';
    END

    -- 4. TABELA CONVENIOS (XClinic)
    IF OBJECT_ID(N'dbo.CONVENIOS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.CONVENIOS (
            CONVENIOID int IDENTITY PRIMARY KEY,
            CONVENIOCOD varchar(6) NULL,
            DESCRICAO varchar(30) NOT NULL,
            -- Campos adicionais para demo
            ativo bit NOT NULL DEFAULT 1,
            fixtureOnly bit NOT NULL DEFAULT 1
        );
        PRINT 'Tabela CONVENIOS criada (XClinic).';
    END

    -- 5. TABELA CONVENIOSPLANOS (XClinic)
    IF OBJECT_ID(N'dbo.CONVENIOSPLANOS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.CONVENIOSPLANOS (
            CONVENIOID int NOT NULL,
            PLANOID int NOT NULL,
            PLANODESCRICAO varchar(30) NOT NULL,
            -- Campos adicionais para demo
            ativo bit NOT NULL DEFAULT 1,
            fixtureOnly bit NOT NULL DEFAULT 1,
            CONSTRAINT FK_CONVENIOSPLANOS_convenio FOREIGN KEY (CONVENIOID) REFERENCES dbo.CONVENIOS(CONVENIOID),
            CONSTRAINT PK_CONVENIOSPLANOS PRIMARY KEY (CONVENIOID, PLANOID)
        );
        PRINT 'Tabela CONVENIOSPLANOS criada (XClinic).';
    END

    -- 6. TABELA PROCEDIMENTOS (XClinic - simplificada)
    IF OBJECT_ID(N'dbo.PROCEDIMENTOS', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.PROCEDIMENTOS (
            id int IDENTITY PRIMARY KEY,
            codigo varchar(20) NOT NULL UNIQUE,
            descricao nvarchar(200) NOT NULL,
            especialidadeId int NULL,
            tipo varchar(20) NOT NULL CHECK (tipo IN ('CIRURGIA', 'PROCEDIMENTO', 'EXAME')),
            ativo bit NOT NULL DEFAULT 1,
            fixtureOnly bit NOT NULL DEFAULT 1,
            CONSTRAINT FK_PROCEDIMENTOS_especialidade FOREIGN KEY (especialidadeId) REFERENCES dbo.ESPECIALIDADES(id),
            CONSTRAINT CK_PROCEDIMENTOS_codigo CHECK (codigo LIKE 'DEMO_%')
        );
        PRINT 'Tabela PROCEDIMENTOS criada.';
    END

    -- 7. Inserir especialidades da Proctogastro
    IF NOT EXISTS (SELECT 1 FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_GASTRO')
        INSERT dbo.ESPECIALIDADES(codigo, descricao, ativo, fixtureOnly)
        VALUES ('DEMO_GASTRO', N'Gastroenterologia', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_PROCTO')
        INSERT dbo.ESPECIALIDADES(codigo, descricao, ativo, fixtureOnly)
        VALUES ('DEMO_PROCTO', N'Proctologia / Coloproctologia', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_CIRURGIA')
        INSERT dbo.ESPECIALIDADES(codigo, descricao, ativo, fixtureOnly)
        VALUES ('DEMO_CIRURGIA', N'Cirurgia Geral / Aparelho Digestivo', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_ONCO')
        INSERT dbo.ESPECIALIDADES(codigo, descricao, ativo, fixtureOnly)
        VALUES ('DEMO_ONCO', N'Oncologia', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_OBESIDADE')
        INSERT dbo.ESPECIALIDADES(codigo, descricao, ativo, fixtureOnly)
        VALUES ('DEMO_OBESIDADE', N'Atendimento à Obesidade', 1, 1);

    PRINT 'Especialidades inseridas.';

    -- 8. Inserir médicos fictícios
    IF NOT EXISTS (SELECT 1 FROM dbo.MEDICOS WHERE nome = N'Dr. Gastroenterologista DEMO')
        INSERT dbo.MEDICOS(nome, crm, ativo, fixtureOnly)
        VALUES (N'Dr. Gastroenterologista DEMO', 'DEMO_GASTRO_001', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.MEDICOS WHERE nome = N'Dra. Proctologista DEMO')
        INSERT dbo.MEDICOS(nome, crm, ativo, fixtureOnly)
        VALUES (N'Dra. Proctologista DEMO', 'DEMO_PROCTO_001', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.MEDICOS WHERE nome = N'Dr. Cirurgião DEMO')
        INSERT dbo.MEDICOS(nome, crm, ativo, fixtureOnly)
        VALUES (N'Dr. Cirurgião DEMO', 'DEMO_CIRURGIA_001', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.MEDICOS WHERE nome = N'Dra. Oncologista DEMO')
        INSERT dbo.MEDICOS(nome, crm, ativo, fixtureOnly)
        VALUES (N'Dra. Oncologista DEMO', 'DEMO_ONCO_001', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.MEDICOS WHERE nome = N'Dr. Obesidade DEMO')
        INSERT dbo.MEDICOS(nome, crm, ativo, fixtureOnly)
        VALUES (N'Dr. Obesidade DEMO', 'DEMO_OBESIDADE_001', 1, 1);

    PRINT 'Médicos inseridos.';

    -- 9. Associar médicos às especialidades (MEDICOSESPEC)
    DECLARE @GastroMedicoId int = (SELECT id FROM dbo.MEDICOS WHERE nome = N'Dr. Gastroenterologista DEMO');
    DECLARE @GastroEspecId int = (SELECT id FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_GASTRO');
    IF @GastroMedicoId IS NOT NULL AND @GastroEspecId IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.MEDICOSESPEC WHERE medicoId = @GastroMedicoId AND especialidadeId = @GastroEspecId)
        INSERT dbo.MEDICOSESPEC(medicoId, especialidadeId, ativo, fixtureOnly)
        VALUES (@GastroMedicoId, @GastroEspecId, 1, 1);

    DECLARE @ProctoMedicoId int = (SELECT id FROM dbo.MEDICOS WHERE nome = N'Dra. Proctologista DEMO');
    DECLARE @ProctoEspecId int = (SELECT id FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_PROCTO');
    IF @ProctoMedicoId IS NOT NULL AND @ProctoEspecId IS Not NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.MEDICOSESPEC WHERE medicoId = @ProctoMedicoId AND especialidadeId = @ProctoEspecId)
        INSERT dbo.MEDICOSESPEC(medicoId, especialidadeId, ativo, fixtureOnly)
        VALUES (@ProctoMedicoId, @ProctoEspecId, 1, 1);

    DECLARE @CirurgiaMedicoId int = (SELECT id FROM dbo.MEDICOS WHERE nome = N'Dr. Cirurgião DEMO');
    DECLARE @CirurgiaEspecId int = (SELECT id FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_CIRURGIA');
    IF @CirurgiaMedicoId IS Not NULL AND @CirurgiaEspecId IS Not NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.MEDICOSESPEC WHERE medicoId = @CirurgiaMedicoId AND especialidadeId = @CirurgiaEspecId)
        INSERT dbo.MEDICOSESPEC(medicoId, especialidadeId, ativo, fixtureOnly)
        VALUES (@CirurgiaMedicoId, @CirurgiaEspecId, 1, 1);

    DECLARE @OncoMedicoId int = (SELECT id FROM dbo.MEDICOS WHERE nome = N'Dra. Oncologista DEMO');
    DECLARE @OncoEspecId int = (SELECT id FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_ONCO');
    IF @OncoMedicoId IS Not NULL AND @OncoEspecId IS Not NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.MEDICOSESPEC WHERE medicoId = @OncoMedicoId AND especialidadeId = @OncoEspecId)
        INSERT dbo.MEDICOSESPEC(medicoId, especialidadeId, ativo, fixtureOnly)
        VALUES (@OncoMedicoId, @OncoEspecId, 1, 1);

    DECLARE @ObesidadeMedicoId int = (SELECT id FROM dbo.MEDICOS WHERE nome = N'Dr. Obesidade DEMO');
    DECLARE @ObesidadeEspecId int = (SELECT id FROM dbo.ESPECIALIDADES WHERE codigo = 'DEMO_OBESIDADE');
    IF @ObesidadeMedicoId IS Not NULL AND @ObesidadeEspecId Is Not NULL
        AND NOT EXISTS (SELECT 1 FROM dbo.MEDICOSESPEC WHERE medicoId = @ObesidadeMedicoId AND especialidadeId = @ObesidadeEspecId)
        INSERT dbo.MEDICOSESPEC(medicoId, especialidadeId, ativo, fixtureOnly)
        VALUES (@ObesidadeMedicoId, @ObesidadeEspecId, 1, 1);

    PRINT 'Médicos associados às especialidades.';

    -- 10. Inserir convênios DEMO
    IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOS WHERE codigo = 'DEMO_UNIMED')
        INSERT dbo.CONVENIOS(codigo, nome, ativo, fixtureOnly)
        VALUES ('DEMO_UNIMED', N'Unimed DEMO (Fictício)', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOS WHERE codigo = 'DEMO_BRADESCO')
        INSERT dbo.CONVENIOS(codigo, nome, ativo, fixtureOnly)
        VALUES ('DEMO_BRADESCO', N'Bradesco DEMO (Fictício)', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOS WHERE codigo = 'DEMO_SULAMERICA')
        INSERT dbo.CONVENIOS(codigo, nome, ativo, fixtureOnly)
        VALUES ('DEMO_SULAMERICA', N'SulAmérica DEMO (Fictício)', 1, 1);

    PRINT 'Convênios inseridos.';

    -- 11. Inserir planos de convênio
    DECLARE @UnimedId int = (SELECT id FROM dbo.CONVENIOS WHERE codigo = 'DEMO_UNIMED');
    IF @UnimedId IS Not NULL
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOSPLANOS WHERE convenioId = @UnimedId AND codigo = 'DEMO_REFERENCIA')
            INSERT dbo.CONVENIOSPLANOS(convenioId, codigo, nome, ativo, fixtureOnly)
            VALUES (@UnimedId, 'DEMO_REFERENCIA', N'Referência DEMO', 1, 1);
        IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOSPLANOS WHERE convenioId = @UnimedId AND codigo = 'DEMO_EXECUTIVO')
            INSERT dbo.CONVENIOSPLANOS(convenioId, codigo, nome, ativo, fixtureOnly)
            VALUES (@UnimedId, 'DEMO_EXECUTIVO', N'Executivo DEMO', 1, 1);
    END

    DECLARE @BradescoId int = (SELECT id FROM dbo.CONVENIOS WHERE codigo = 'DEMO_BRADESCO');
    IF @BradescoId IS Not NULL
    BEGIN
        IF NOT EXISTS (SELECT 1 FROM dbo.CONVENIOSPLANOS WHERE convenioId = @BradescoId AND codigo = 'DEMO_NACIONAL')
            INSERT dbo.CONVENIOSPLANOS(convenioId, codigo, nome, ativo, fixtureOnly)
            VALUES (@BradescoId, 'DEMO_NACIONAL', N'Nacional DEMO', 1, 1);
    END

    PRINT 'Planos de convênio inseridos.';

    -- 12. Inserir procedimentos básicos
    IF NOT EXISTS (SELECT 1 FROM dbo.PROCEDIMENTOS WHERE codigo = 'DEMO_LIGADURA')
        INSERT dbo.PROCEDIMENTOS(codigo, descricao, especialidadeId, tipo, ativo, fixtureOnly)
        VALUES ('DEMO_LIGADURA', N'Ligadura Elástica', @ProctoEspecId, 'PROCEDIMENTO', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.PROCEDIMENTOS WHERE codigo = 'DEMO_COLONOSCOPIA')
        INSERT dbo.PROCEDIMENTOS(codigo, descricao, especialidadeId, tipo, ativo, fixtureOnly)
        VALUES ('DEMO_COLONOSCOPIA', N'Colonoscopia', @GastroEspecId, 'EXAME', 1, 1);

    IF NOT EXISTS (SELECT 1 FROM dbo.PROCEDIMENTOS WHERE codigo = 'DEMO_ENDOSCOPIA')
        INSERT dbo.PROCEDIMENTOS(codigo, descricao, especialidadeId, tipo, ativo, fixtureOnly)
        VALUES ('DEMO_ENDOSCOPIA', N'Endoscopia', @GastroEspecId, 'EXAME', 1, 1);

    PRINT 'Procedimentos inseridos.';

    COMMIT TRANSACTION;

    PRINT '=== ADAPTAÇÃO XClinic CONCLUÍDA ===';
    PRINT 'Tabelas criadas/verificadas:';
    PRINT '  - ESPECIALIDADES';
    PRINT '  - MEDICOS';
    PRINT '  - MEDICOSESPEC';
    PRINT '  - CONVENIOS';
    PRINT '  - CONVENIOSPLANOS';
    PRINT '  - PROCEDIMENTOS';
    PRINT '';
    PRINT 'Dados fictícios inseridos:';
    PRINT '  - 5 especialidades da Proctogastro';
    PRINT '  - 5 médicos fictícios';
    PRINT '  - 5 associações médico-especialidade';
    PRINT '  - 3 convênios DEMO';
    PRINT '  - 3 planos de convênio';
    PRINT '  - 3 procedimentos básicos';

END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    PRINT 'ERRO: ' + ERROR_MESSAGE();
    THROW;
END CATCH;
