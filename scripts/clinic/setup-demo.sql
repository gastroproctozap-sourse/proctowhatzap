IF DB_ID(N'WhatzapClinicDemo') IS NULL CREATE DATABASE WhatzapClinicDemo;
GO
USE WhatzapClinicDemo;
GO
IF OBJECT_ID('dbo.Patients') IS NULL
CREATE TABLE dbo.Patients (id int IDENTITY PRIMARY KEY, name nvarchar(120) NOT NULL, document varchar(20) NOT NULL UNIQUE, phone varchar(25) NOT NULL);
IF NOT EXISTS (SELECT 1 FROM dbo.Patients)
INSERT dbo.Patients(name,document,phone) VALUES (N'Ana Paciente Demo','DEMO001','5500000000001'),(N'Bruno Paciente Demo','DEMO002','5500000000002'),(N'Carla Paciente Demo','DEMO003','5500000000003');
GO
-- NOTA: as tabelas fictícias dbo.Professionals, dbo.Slots,
-- dbo.AppointmentRequests e dbo.DemoProfessionalPaymentModes foram
-- eliminadas definitivamente. A identidade oficial dos médicos é
-- MED:{MEDICOID} proveniente de dbo.MEDICOS. Não recriar essas tabelas.
