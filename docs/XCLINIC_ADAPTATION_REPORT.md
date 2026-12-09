# RELATÓRIO — ADAPTAÇÃO WHATZAPCLINICDEMO AO MODELO XCLINIC

## OBJETIVO
Adaptar o banco demonstrativo `WhatzapClinicDemo` para representar as principais estruturas do XClinic, usando exclusivamente dados fictícios, preservando as tabelas existentes.

## TABELAS XCLINIC CRIADAS

| Tabela | Colunas (XClinic) | Versão |
|--------|-------------------|--------|
| `ESPECIALIDADES` | ESPECID, DESCRICAO | XClinic (DESCRICAO ampliada para varchar(50) — original é varchar(30), insuficiente para "Cirurgia Geral / Aparelho Digestivo") |
| `MEDICOS` | MEDICOID, CRM, NOME, TIPO | XClinic reduzido (XClinic tem ~50 colunas; mantidas apenas as essenciais + fixtureOnly/ativo) |
| `MEDICOSESPEC` | MEDICOID, ESPECID, PADRAO | XClinic exata |
| `CONVENIOS` | CONVENIOID, CONVENIOCOD, DESCRICAO | XClinic reduzido (XClinic tem ~40 colunas) |
| `CONVENIOSPLANOS` | CONVENIOID, PLANOID, PLANODESCRICAO | XClinic reduzido (XClinic tem ~30 colunas) |
| `PROCEDIMENTOS` | id, codigo, descricao, especialidadeId, tipo | Demo simplificado (não existe PROCEDIMENTOS direto no XClinic — lá usa PROC/PROCEDIMENTOS com estrutura diferente) |

## DADOS FICTÍCIOS INSERIDOS

### Especialidades (5)
1. Gastroenterologia
2. Proctologia / Coloproctologia
3. Cirurgia Geral / Aparelho Digestivo
4. Oncologia
5. Atendimento à Obesidade

### Médicos (5) — CRM fictício DEMO001-005
- Dr. Gastroenterologista DEMO → Gastroenterologia
- Dra. Proctologista DEMO → Proctologia / Coloproctologia
- Dr. Cirurgiao DEMO → Cirurgia Geral / Aparelho Digestivo
- Dra. Oncologista DEMO → Oncologia
- Dr. Obesidade DEMO → Atendimento à Obesidade

### Convênios (3) — todos marcados fixtureOnly=1
- Unimed DEMO (CONVENIOCOD: DEMO01)
- Bradesco DEMO (CONVENIOCOD: DEMO02)
- SulAmerica DEMO (CONVENIOCOD: DEMO03)

### Planos (4)
- Unimed: Referencia DEMO, Executivo DEMO
- Bradesco: Nacional DEMO
- SulAmerica: Premium DEMO

### Procedimentos (3)
- DEMO_LIGADURA (Ligadura Elástica) → Proctologia
- DEMO_COLONOSCOPIA → Gastroenterologia
- DEMO_ENDOSCOPIA → Gastroenterologia

## SLOTS FUTUROS CRIADOS

- **Médico Gastro DEMO** (Gastroenterologia): 168 slots — 19/11 a 19/12/2026, seg-sex 8h-12h
- **Médico Procto DEMO** (Proctologia): 168 slots — mesmo período
- Slots anteriores preservados: 176 originais + novos = ~344 total

## MAPEAMENTO DEMO → XCLINIC

| Conceito | Tabela Demo | Tabela XClinic |
|----------|-------------|----------------|
| Profissional | `Professionals` (id, name, specialty) | `MEDICOS` (MEDICOID, NOME) + `MEDICOSESPEC` → `ESPECIALIDADES` |
| Especialidade | `Professionals.specialty` (texto) | `ESPECIALIDADES.DESCRICAO` |
| Convênio | `DemoProfessionalPaymentModes.payorName` | `CONVENIOS.DESCRICAO` + `CONVENIOSPLANOS` |
| Agenda | `Slots` (professionalId → Professionals) | Slots mantidos (referenciam Professionals) |

**Nota**: Os Slots continuam referenciando `Professionals` (não `MEDICOS`). A ligação é feita via nome/especialidade na query. Futuramente, quando migrar para XClinic real, será necessário mapear `Slots.professionalId` → `MEDICOS.MEDICOID`.

## ARQUIVOS ALTERADOS

1. `scripts/clinic/query.ps1` — novas ações:
   - `especialidades` — lista especialidades XClinic
   - `medicosPorEspecialidade` — médicos por especialidade via MEDICOSESPEC
   - `convenios` — lista convênios
   - `slotsPorEspecialidade` — slots filtrados por especialidade com normalização de nomes

2. `src/lib/clinic/menu-router.ts` — passo 2.3 agora:
   - Consulta `medicosPorEspecialidade` (XClinic)
   - Consulta `slotsPorEspecialidade` (slots reais)
   - Mostra datas disponíveis + médicos por data

## TESTES EXECUTADOS

- ✅ `especialidades` → 5 especialidades retornadas
- ✅ `medicosPorEspecialidade` (procto) → Dra. Proctologista DEMO
- ✅ `slotsPorEspecialidade` (Proctologia) → 50 slots retornados
- ✅ `slotsPorEspecialidade` (Gastroenterologia) → slots a partir de 19/11
- ✅ Dados originais preservados: Patients=4, Professionals=6, Slots=176+, AppointmentRequests=8

## PRÓXIMO TESTE VISUAL

1. Reiniciar servidor: `Ctrl+C` → `npm run dev`
2. WhatsApp → "2" (Consultas)
3. "1" (Convênio) ou "2" (Particular)
4. "1" (Primeira) ou "2" (Retorno)
5. "1" (Gastro) ou "2" (Proctologia)
6. Verificar se mostra datas + médicos disponíveis
