-- WA-AKG — ATUALIZAÇÃO PARA NOMES XClinic
-- Atualiza tabelas existentes para usar nomes de colunas compatíveis com XClinic

IF DB_NAME() <> N'WhatzapClinicDemo'
    THROW 51001, N'Script recusado: execute somente no banco WhatzapClinicDemo.', 1;

SET XACT_ABORT ON;

BEGIN TRY
    BEGIN TRANSACTION;

    -- Verificar se as tabelas XClinic já existem
    IF OBJECT_ID(N'dbo.ESPECIALIDADES', N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.ESPECIALIDADES', N'ESPECID') IS NULL
    BEGIN
        -- Renomear colunas para XClinic
        EXEC sp_rename 'dbo.ESPECIALIDADES.id', 'ESPECID', 'COLUMN';
        EXEC sp_rename 'dbo.ESPECIALIDADES.descricao', 'DESCRICAO', 'COLUMN';
        EXEC sp_rename 'dbo.ESPECIALIDADES.codigo', 'CONVENIOCOD_TEMP', 'COLUMN'; -- Temporário para não conflitar
        PRINT 'Colunas ESPECIALIDADES renomeadas para XClinic.';
    END

    IF OBJECT_ID(N'dbo.MEDICOS', N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.MEDICOS', N'MEDICOID') IS NULL
    BEGIN
        -- Renomear colunas para XClinic
        EXEC sp_rename 'dbo.MEDICOS.id', 'MEDICOID', 'COLUMN';
        EXEC sp_rename 'dbo.MEDICOS.nome', 'NOME', 'COLUMN';
        -- Adicionar coluna TIPO se não existir
        IF COL_LENGTH(N'dbo.MEDICOS', N'TIPO') IS NULL
            ALTER TABLE dbo.MEDICOS ADD TIPO char(1) NOT NULL DEFAULT 'M';
        PRINT 'Colunas MEDICOS renomeadas/adicionadas para XClinic.';
    END

    IF OBJECT_ID(N'dbo.MEDICOSESPEC', N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.MEDICOSESPEC', N'MEDICOID') IS NULL
    BEGIN
        -- Renomear colunas para XClinic
        EXEC sp_rename 'dbo.MEDICOSESPEC.medicoId', 'MEDICOID', 'COLUMN';
        EXEC sp_rename 'dbo.MEDICOSESPEC.especialidadeId', 'ESPECID', 'COLUMN';
        -- Adicionar coluna PADRAO se não existir
        IF COL_LENGTH(N'dbo.MEDICOSESPEC', N'PADRAO') IS NULL
            ALTER TABLE dbo.MEDICOSESPEC ADD PADRAO char(1) NOT NULL DEFAULT 'S';
        -- Recriar PK para XClinic
        ALTER TABLE dbo.MEDICOSESPEC DROP CONSTRAINT IF EXISTS UQ_MEDICOSESPEC_medico_especialidade;
        ALTER TABLE dbo.MEDICOSESPEC ADD CONSTRAINT PK_MEDICOSESPEC PRIMARY KEY (MEDICOID, ESPECID);
        PRINT 'Colunas MEDICOSESPEC renomeadas/adicionadas para XClinic.';
    END

    IF OBJECT_ID(N'dbo.CONVENIOS', N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.CONVENIOS', N'CONVENIOID') IS NULL
    BEGIN
        -- Renomear colunas para XClinic
        EXEC sp_rename 'dbo.CONVENIOS.id', 'CONVENIOID', 'COLUMN';
        EXEC sp_rename 'dbo.CONVENIOS.nome', 'DESCRICAO', 'COLUMN';
        EXEC sp_rename 'dbo.CONVENIOS.codigo', 'CONVENIOCOD', 'COLUMN';
        PRINT 'Colunas CONVENIOS renomeadas para XClinic.';
    END

    IF OBJECT_ID(N'dbo.CONVENIOSPLANOS', N'U') IS NOT NULL
        AND COL_LENGTH(N'dbo.CONVENIOSPLANOS', N'CONVENIOID') IS NULL
    BEGIN
        -- Renomear colunas para XClinic
        EXEC sp_rename 'dbo.CONVENIOSPLANOS.convenioId', 'CONVENIOID', 'COLUMN';
        EXEC sp_rename 'dbo.CONVENIOSPLANOS.nome', 'PLANODESCRICAO', 'COLUMN';
        EXEC sp_rename 'dbo.CONVENIOSPLANOS.codigo', 'PLANOID', 'COLUMN';
        -- Recriar PK para XClinic
        ALTER TABLE dbo.CONVENIOSPLANOS DROP CONSTRAINT IF EXISTS UQ_CONVENIOSPLANOS_convenio_codigo;
        ALTER TABLE dbo.CONVENIOSPLANOS ADD CONSTRAINT PK_CONVENIOSPLANOS PRIMARY KEY (CONVENIOID, PLANOID);
        PRINT 'Colunas CONVENIOSPLANOS renomeadas para XClinic.';
    END

    COMMIT TRANSACTION;

    PRINT '=== ATUALIZAÇÃO XClinic CONCLUÍDA ===';
    PRINT 'Colunas renomeadas para compatibilidade com XClinic.';
    PRINT 'Tabelas atualizadas:';
    PRINT '  - ESPECIALIDADES (ESPECID, DESCRICAO)';
    PRINT '  - MEDICOS (MEDICOID, NOME, TIPO)';
    PRINT '  - MEDICOSESPEC (MEDICOID, ESPECID, PADRAO)';
    PRINT '  - CONVENIOS (CONVENIOID, DESCRICAO, CONVENIOCOD)';
    PRINT '  - CONVENIOSPLANOS (CONVENIOID, PLANOID, PLANODESCRICAO)';

END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    PRINT 'ERRO: ' + ERROR_MESSAGE();
    THROW;
END CATCH;
