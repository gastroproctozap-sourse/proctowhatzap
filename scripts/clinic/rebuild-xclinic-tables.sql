-- WA-AKG — RECONSTRUÇÃO DAS TABELAS XClinic
-- Remove tabelas fixture simplificadas e recria com estrutura XClinic
-- Os dados são apenas fixtures DEMO, recriação é segura

IF DB_NAME() <> N'WhatzapClinicDemo'
    THROW 51001, N'Script recusado: execute somente no banco WhatzapClinicDemo.', 1;

SET XACT_ABORT ON;

BEGIN TRY
    BEGIN TRANSACTION;

    -- =============================================
    -- 1. DROP TABELAS EXISTENTES (estrutura simplificada)
    -- =============================================
    IF OBJECT_ID(N'dbo.MEDICOSESPEC', N'U') IS NOT NULL
        DROP TABLE dbo.MEDICOSESPEC;
    IF OBJECT_ID(N'dbo.CONVENIOSPLANOS', N'U') IS NOT NULL
        DROP TABLE dbo.CONVENIOSPLANOS;
    IF OBJECT_ID(N'dbo.PROCEDIMENTOS', N'U') IS NOT NULL
        DROP TABLE dbo.PROCEDIMENTOS;
    IF OBJECT_ID(N'dbo.MEDICOS', N'U') IS NOT NULL
        DROP TABLE dbo.MEDICOS;
    IF OBJECT_ID(N'dbo.CONVENIOS', N'U') IS NOT NULL
        DROP TABLE dbo.CONVENIOS;
    IF OBJECT_ID(N'dbo.ESPECIALIDADES', N'U') IS NOT NULL
        DROP TABLE dbo.ESPECIALIDADES;

    PRINT 'Tabelas simplificadas removidas.';

    -- =============================================
    -- 2. CRIAR TABELAS COM ESTRUTURA XClinic
    -- =============================================

    -- ESPECIALIDADES (XClinic)
    CREATE TABLE dbo.ESPECIALIDADES (
        ESPECID int IDENTITY PRIMARY KEY,
        DESCRICAO varchar(30) NOT NULL,
        ativo bit NOT NULL DEFAULT 1,
        fixtureOnly bit NOT NULL DEFAULT 1
    );
    PRINT 'ESPECIALIDADES criada.';

    -- MEDICOS (XClinic, versão reduzida)
    CREATE TABLE dbo.MEDICOS (
        MEDICOID int IDENTITY PRIMARY KEY,
        CRM varchar(12) NOT NULL,
        NOME varchar(70) NOT NULL,
        TIPO char(1) NOT NULL DEFAULT 'M',
        ativo bit NOT NULL DEFAULT 1,
        fixtureOnly bit NOT NULL DEFAULT 1,
        CONSTRAINT CK_MEDICOS_crm CHECK (CRM LIKE 'DEMO_%')
    );
    PRINT 'MEDICOS criada.';

    -- MEDICOSESPEC (XClinic)
    CREATE TABLE dbo.MEDICOSESPEC (
        MEDICOID int NOT NULL,
        ESPECID int NOT NULL,
        PADRAO char(1) NOT NULL DEFAULT 'S',
        fixtureOnly bit NOT NULL DEFAULT 1,
        CONSTRAINT PK_MEDICOSESPEC PRIMARY KEY (MEDICOID, ESPECID),
        CONSTRAINT FK_MEDICOSESPEC_medico FOREIGN KEY (MEDICOID) REFERENCES dbo.MEDICOS(MEDICOID),
        CONSTRAINT FK_MEDICOSESPEC_especialidade FOREIGN KEY (ESPECID) REFERENCES dbo.ESPECIALIDADES(ESPECID)
    );
    PRINT 'MEDICOSESPEC criada.';

    -- CONVENIOS (XClinic, versão reduzida)
    CREATE TABLE dbo.CONVENIOS (
        CONVENIOID int IDENTITY PRIMARY KEY,
        CONVENIOCOD varchar(6) NULL,
        DESCRICAO varchar(30) NOT NULL,
        ativo bit NOT NULL DEFAULT 1,
        fixtureOnly bit NOT NULL DEFAULT 1
    );
    PRINT 'CONVENIOS criada.';

    -- CONVENIOSPLANOS (XClinic, versão reduzida)
    CREATE TABLE dbo.CONVENIOSPLANOS (
        CONVENIOID int NOT NULL,
        PLANOID int NOT NULL,
        PLANODESCRICAO varchar(30) NOT NULL,
        ativo bit NOT NULL DEFAULT 1,
        fixtureOnly bit NOT NULL DEFAULT 1,
        CONSTRAINT PK_CONVENIOSPLANOS PRIMARY KEY (CONVENIOID, PLANOID),
        CONSTRAINT FK_CONVENIOSPLANOS_convenio FOREIGN KEY (CONVENIOID) REFERENCES dbo.CONVENIOS(CONVENIOID)
    );
    PRINT 'CONVENIOSPLANOS criada.';

    -- PROCEDIMENTOS (demo, simplificado)
    CREATE TABLE dbo.PROCEDIMENTOS (
        id int IDENTITY PRIMARY KEY,
        codigo varchar(20) NOT NULL UNIQUE,
        descricao nvarchar(200) NOT NULL,
        especialidadeId int NULL,
        tipo varchar(20) NOT NULL CHECK (tipo IN ('CIRURGIA', 'PROCEDIMENTO', 'EXAME')),
        ativo bit NOT NULL DEFAULT 1,
        fixtureOnly bit NOT NULL DEFAULT 1,
        CONSTRAINT FK_PROCEDIMENTOS_especialidade FOREIGN KEY (especialidadeId) REFERENCES dbo.ESPECIALIDADES(ESPECID),
        CONSTRAINT CK_PROCEDIMENTOS_codigo CHECK (codigo LIKE 'DEMO_%')
    );
    PRINT 'PROCEDIMENTOS criada.';

    -- =============================================
    -- 3. INSERIR ESPECIALIDADES
    -- =============================================
    INSERT dbo.ESPECIALIDADES(DESCRICAO, ativo, fixtureOnly) VALUES
        (N'Gastroenterologia', 1, 1),
        (N'Proctologia / Coloproctologia', 1, 1),
        (N'Cirurgia Geral / Aparelho Digestivo', 1, 1),
        (N'Oncologia', 1, 1),
        (N'Atendimento à Obesidade', 1, 1);
    PRINT 'Especialidades inseridas.';

    -- =============================================
    -- 4. INSERIR MÉDICOS
    -- =============================================
    INSERT dbo.MEDICOS(CRM, NOME, TIPO, ativo, fixtureOnly) VALUES
        ('DEMO_GASTRO_001', N'Dr. Gastroenterologista DEMO', 'M', 1, 1),
        ('DEMO_PROCTO_001', N'Dra. Proctologista DEMO', 'M', 1, 1),
        ('DEMO_CIRURGIA_001', N'Dr. Cirurgião DEMO', 'M', 1, 1),
        ('DEMO_ONCO_001', N'Dra. Oncologista DEMO', 'M', 1, 1),
        ('DEMO_OBESIDADE_001', N'Dr. Obesidade DEMO', 'M', 1, 1);
    PRINT 'Médicos inseridos.';

    -- =============================================
    -- 5. ASSOCIAR MÉDICOS ÀS ESPECIALIDADES
    -- =============================================
    INSERT dbo.MEDICOSESPEC(MEDICOID, ESPECID, PADRAO, fixtureOnly)
    SELECT m.MEDICOID, e.ESPECID, 'S', 1
    FROM dbo.MEDICOS m
    CROSS JOIN dbo.ESPECIALIDADES e
    WHERE 
        (m.NOME = N'Dr. Gastroenterologista DEMO' AND e.DESCRICAO = N'Gastroenterologia') OR
        (m.NOME = N'Dra. Proctologista DEMO' AND e.DESCRICAO = N'Proctologia / Coloproctologia') OR
        (m.NOME = N'Dr. Cirurgião DEMO' AND e.DESCRICAO = N'Cirurgia Geral / Aparelho Digestivo') OR
        (m.NOME = N'Dra. Oncologista DEMO' AND e.DESCRICAO = N'Oncologia') OR
        (m.NOME = N'Dr. Obesidade DEMO' AND e.DESCRICAO = N'Atendimento à Obesidade');
    PRINT 'Médicos associados às especialidades.';

    -- =============================================
    -- 6. INSERIR CONVÊNIOS
    -- =============================================
    INSERT dbo.CONVENIOS(CONVENIOCOD, DESCRICAO, ativo, fixtureOnly) VALUES
        ('DEMOUNIM', N'Unimed DEMO (Fictício)', 1, 1),
        ('DEMOBRAD', N'Bradesco DEMO (Fictício)', 1, 1),
        ('DEMOSULA', N'SulAmérica DEMO (Fictício)', 1, 1);
    PRINT 'Convênios inseridos.';

    -- =============================================
    -- 7. INSERIR PLANOS DE CONVÊNIO
    -- =============================================
    INSERT dbo.CONVENIOSPLANOS(CONVENIOID, PLANOID, PLANODESCRICAO, ativo, fixtureOnly)
    SELECT c.CONVENIOID, planos.PLANOID, planos.PLANODESCRICAO, 1, 1
    FROM dbo.CONVENIOS c
    CROSS JOIN (VALUES 
        (1, N'Referência DEMO'),
        (2, N'Executivo DEMO'),
        (3, N'Nacional DEMO')
    ) planos(PLANOID, PLANODESCRICAO)
    WHERE c.DESCRICAO = N'Unimed DEMO (Fictício)'
       OR c.DESCRICAO = N'Bradesco DEMO (Fictício)'
       OR c.DESCRICAO = N'SulAmérica DEMO (Fictício)';
    PRINT 'Planos de convênio inseridos.';

    -- =============================================
    -- 8. INSERIR PROCEDIMENTOS
    -- =============================================
    DECLARE @GastroEspecId int = (SELECT ESPECID FROM dbo.ESPECIALIDADES WHERE DESCRICAO = N'Gastroenterologia');
    DECLARE @ProctoEspecId int = (SELECT ESPECID FROM dbo.ESPECIALIDADES WHERE DESCRICAO = N'Proctologia / Coloproctologia');
    
    INSERT dbo.PROCEDIMENTOS(codigo, descricao, especialidadeId, tipo, ativo, fixtureOnly) VALUES
        ('DEMO_LIGADURA', N'Ligadura Elástica', @ProctoEspecId, 'PROCEDIMENTO', 1, 1),
        ('DEMO_COLONOSCOPIA', N'Colonoscopia', @GastroEspecId, 'EXAME', 1, 1),
        ('DEMO_ENDOSCOPIA', N'Endoscopia', @GastroEspecId, 'EXAME', 1, 1);
    PRINT 'Procedimentos inseridos.';

    COMMIT TRANSACTION;

    PRINT '=== RECONSTRUÇÃO XClinic CONCLUÍDA ===';
    PRINT '';
    PRINT 'Estrutura criada:';
    PRINT '  ESPECIALIDADES: ESPECID, DESCRICAO (XClinic)';
    PRINT '  MEDICOS: MEDICOID, CRM, NOME, TIPO (XClinic reduzido)';
    PRINT '  MEDICOSESPEC: MEDICOID, ESPECID, PADRAO (XClinic)';
    PRINT '  CONVENIOS: CONVENIOID, CONVENIOCOD, DESCRICAO (XClinic reduzido)';
    PRINT '  CONVENIOSPLANOS: CONVENIOID, PLANOID, PLANODESCRICAO (XClinic reduzido)';
    PRINT '  PROCEDIMENTOS: demo simplificado';
    PRINT '';
    PRINT 'Dados inseridos:';
    PRINT '  - 5 especialidades Proctogastro';
    PRINT '  - 5 médicos fictícios';
    PRINT '  - 5 associações médico-especialidade';
    PRINT '  - 3 convênios DEMO';
    PRINT '  - 9 planos de convênio (3 por convênio)';
    PRINT '  - 3 procedimentos';

END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    PRINT 'ERRO: ' + ERROR_MESSAGE();
    THROW;
END CATCH;
