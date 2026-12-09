IF DB_NAME() <> N'WhatzapClinicDemo'
    THROW 51001, N'Fixture recusado: execute somente no banco WhatzapClinicDemo.', 1;
GO

SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF COL_LENGTH(N'dbo.Patients', N'birthDate') IS NULL
    ALTER TABLE dbo.Patients ADD birthDate date NULL;

IF NOT EXISTS (SELECT 1 FROM dbo.Patients WHERE document = 'DEMO001')
    INSERT dbo.Patients(name, document, phone, birthDate)
    VALUES (N'Ana Paciente Demo', 'DEMO001', '5500000000001', '1990-04-05');
ELSE IF EXISTS (
    SELECT 1 FROM dbo.Patients
    WHERE document = 'DEMO001' AND name = N'Ana Paciente Demo' AND birthDate IS NULL
)
    UPDATE dbo.Patients SET birthDate = '1990-04-05' WHERE document = 'DEMO001';

IF NOT EXISTS (SELECT 1 FROM dbo.Patients WHERE document = 'DEMO004')
    INSERT dbo.Patients(name, document, phone, birthDate)
    VALUES (N'Beatriz Gastro Demo', 'DEMO004', '5500000000004', '1988-06-14');

IF NOT EXISTS (SELECT 1 FROM dbo.Patients WHERE document = 'DEMO005')
    INSERT dbo.Patients(name, document, phone, birthDate)
    VALUES (N'Caio Retorno Demo', 'DEMO005', '5500000000005', '1979-11-23');

COMMIT;
GO
-- NOTA: fixtures de Professionals/Slots/AppointmentRequests/
-- DemoProfessionalPaymentModes foram eliminados. Essas tabelas não
-- existem mais no banco demo; não recriá-las.
