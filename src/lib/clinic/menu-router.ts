import { spawn } from 'child_process';
import path from 'path';
import { retrieveKnowledge, selectRelevantKnowledge, knowledgeInstructions, type KnowledgeSource } from '../knowledge/rag';
import { storeConfigured } from '../supabase/store';
import {
  handleConsultationMessage,
  SLOT_OPTIONS_TTL_MS,
  extractCpf,
  isValidCpf,
  type ConsultationAgendaDeps,
  type ConsultationContext,
} from './consultation-flow';
import {
  matchExamProcedureOptions,
  matchExamProfessional,
  type ExamProcedureOption,
  type ExamProfessionalOption,
  type ExamSlotOption,
  type ExamAgendaOps,
  defaultExamAgendaOps,
} from './exam-agenda';
import type { CatalogModality } from './agenda-store';
import { pendingRequestText } from './message-templates';
import { MAIN_MENU_REPLY } from './conversation-style';

export interface MenuOption {
  id: 'exams' | 'consultations' | 'procedures' | 'other';
  name: string;
  // "number" = dígito do menu (não carrega intenção); "text" = linguagem
  // natural (a mensagem pode já conter respostas do fluxo de consultas);
  // "menu" = clique em menu interativo (id determinístico, sem trigger).
  via?: 'number' | 'text' | 'menu';
}

export type ClinicQueryFn = typeof clinicQuery;

// Resposta do fluxo de menu. humanHandoff=true sinaliza ao attend que a
// automação deve ser pausada e a conversa encaminhada à recepção
// (ex.: guia de convênio recebida aguardando validação humana).
export type FlowReply = { response: string; newState: ConversationFlowState; humanHandoff?: boolean };

// Estado do fluxo de atendimento
export interface ConversationFlowState {
  activeFlow: 'exams' | 'consultations' | 'procedures' | 'other' | null;
  data: {
    // Consultas
    modality?: 'convenio' | 'particular';
    consultationType?: 'primeira' | 'retorno';
    specialty?: string;
    needsHelpWithSpecialty?: boolean;
    // Coleta de dados
    fullName?: string;
    cpf?: string;
    birthDate?: string;
    convenioName?: string;
    turnoPreference?: 'manha' | 'tarde';
    // Procedimentos
    hasMedicalRequest?: boolean;
    // Outros
    examType?: string;
    examProcedureId?: string;
    procedureType?: string;
    datePreference?: string;
    // Consultas — fluxo persistido no Supabase (consultation-flow.ts)
    awaitingPlanName?: boolean;
    awaitingSpecHelp?: boolean;
    specialtyId?: string;
    professionalId?: string | null;
    professionalName?: string;
    slotId?: string;
    slotLabel?: string;
    slotStartsAt?: string;
    slotOptions?: Array<{ id: string; startsAt: string; professionalName: string | null; professionalId?: string | null }>;
    slotView?: string[];
    // Marca temporal da última consulta à agenda — opções de horário têm
    // validade curta e nunca são reapresentadas como atuais após o TTL.
    slotOptionsAt?: number;
    patientId?: string;
    patientName?: string;
    patientPhone?: string;
    patientStage?: 'confirm' | 'name' | 'choose' | 'documents' | 'verify' | 'cpf';
    // Candidato confirmado sem documento/nascimento no cadastro — o CPF
    // informado decide o vínculo (oficial por documento ou enriquecimento).
    cpfCandidateId?: string;
    patientCandidates?: Array<{ id: string; fullName: string; document: string | null; birthDate?: string | null; source: string }>;
    verifyCandidateId?: string;
    patientVerification?: 'confirmado' | 'pulado' | 'pendente';
    // Exames — coleta de identificação antes de registrar a solicitação
    chosenSlotId?: string;
    awaitingPatientData?: boolean;
    // Lista numerada de exames efetivamente apresentada ao paciente —
    // a escolha por número resolve o id real do catálogo, nunca o
    // índice de um array volátil.
    examOptions?: Array<{ id: string; name: string }>;
    // Página atual da lista numerada de exames (paginação de 5 em 5).
    // examOptions guarda o catálogo completo — a página só define qual
    // fatia está numerada na tela; a seleção sempre resolve o id real.
    examPage?: number;
    specialtyOptions?: Array<{ id: string; name: string }>;
    professionalOptions?: Array<{ id: string; name: string }>;
    // Exames por convênio: guia médica obrigatória + validação humana
    examGuideStatus?: 'awaiting' | 'received';
    // Exame identificado sem modalidade (convênio/particular) — a IA
    // deve perguntar antes de qualquer oferta de horários.
    awaitingModality?: boolean;
    // Pistas de linguagem natural extraídas das mensagens (consultation-flow)
    specialtyQuery?: string;
    professionalQuery?: string;
    professionalAny?: boolean;
    slotPreference?: { date?: string; weekday?: number; period?: 'manha' | 'tarde' | 'noite'; earliest?: boolean; nextWeek?: boolean; minHour?: number };
    referredPatient?: 'self' | 'third_party';
    changeRequested?: boolean;
  };
  lastQuestion?: string;
  step?: number;
}

// Extrair informações da mensagem usando regex simples
function extractInfo(message: string, flow: string): Partial<ConversationFlowState['data']> {
  const normalized = message.toLowerCase();
  const data: Partial<ConversationFlowState['data']> = {};

  // Tipo de consulta
  if (normalized.includes('nova') || normalized.includes('primeira')) {
    data.consultationType = 'primeira';
  } else if (normalized.includes('retorno') || normalized.includes('reconsulta')) {
    data.consultationType = 'retorno';
  }

  // Especialidades comuns
  const specialties = ['gastroenterologia', 'proctologia', 'cirurgia', 'clínica geral', 'cardiologia'];
  for (const specialty of specialties) {
    if (normalized.includes(specialty.toLowerCase())) {
      data.specialty = specialty;
      break;
    }
  }

  // Tipos de exame
  if (normalized.includes('colonoscopia')) data.examType = 'colonoscopia';
  else if (normalized.includes('endoscopia')) data.examType = 'endoscopia';
  else if (normalized.includes('ultrassonografia') || normalized.includes('ultrassom')) data.examType = 'ultrassonografia';

  return data;
}

export async function clinicQuery<T>(payload: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File',
      path.join(process.cwd(), 'scripts/clinic/query.ps1')
    ], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('SQL Server timeout (30s)'));
    }, 30000);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', () => {}); // Suppress stderr

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(output.replace(/^\uFEFF/, ''));
        if (code !== 0 || result.error) {
          reject(result.error || 'Falha na conexão');
        } else {
          resolve(result as T);
        }
      } catch (error) {
        reject(error);
      }
    });

    child.stdin.end(JSON.stringify(payload));
  });
}

export function detectMenuOption(message: string): MenuOption | null {
  const normalized = message.toLowerCase().trim();
  
  // Detectar opção por número
  if (normalized === '1' || normalized === '1️⃣' || normalized === '1 ' || normalized === '1.' || normalized.startsWith('1 ')) {
    return { id: 'exams', name: 'Exames', via: 'number' };
  }
  if (normalized === '2' || normalized === '2️⃣' || normalized === '2 ' || normalized === '2.' || normalized.startsWith('2 ')) {
    return { id: 'consultations', name: 'Consultas', via: 'number' };
  }
  if (normalized === '3' || normalized === '3️⃣' || normalized === '3 ' || normalized === '3.' || normalized.startsWith('3 ')) {
    return { id: 'procedures', name: 'Procedimentos', via: 'number' };
  }
  if (normalized === '4' || normalized === '4️⃣' || normalized === '4 ' || normalized === '4.' || normalized.startsWith('4 ')) {
    return { id: 'other', name: 'Outros assuntos', via: 'number' };
  }
  
  // Perguntas não são seleção de menu — seguem para RAG/identificação
  if (/[?？]/.test(normalized) || /^(qual|quais|como|onde|quando|por que|porque|quem|quanto|qto|cuja?|estou|posso|poderia|gostaria de saber|queria saber|quero saber)\b/.test(normalized)) {
    return null;
  }

  // Dúvidas de preço/preparo/endereço/convênio são conhecimento (RAG),
  // não pedido de agendamento — mesmo contendo "consulta"/"exame".
  if (/\b(valor|preco|preço|custa|custam|preparo|jejum|endereco|endereço|telefone|estacionamento|funcionamento)\b/.test(normalized)) {
    return null;
  }
  if (/\b(convenio|convênio|plano de sa[uú]de)\b.*\b(aceita|atende|cobre|quais|lista)/.test(normalized)) {
    return null;
  }

  // Detectar por texto
  if (normalized.includes('exame') || normalized.includes('exames')
    || /\b(colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-x)\b/.test(normalized)) {
    return { id: 'exams', name: 'Exames', via: 'text' };
  }
  if (normalized.includes('consulta') || normalized.includes('consultas')) {
    return { id: 'consultations', name: 'Consultas', via: 'text' };
  }
  if (normalized.includes('procedimento') || normalized.includes('procedimentos') || normalized.includes('cirurgia') || normalized.includes('cirurgias')) {
    return { id: 'procedures', name: 'Procedimentos', via: 'text' };
  }
  if (normalized.includes('outro') || normalized.includes('outros') || normalized.includes('financeiro') || normalized.includes('localização') || normalized.includes('horário') || normalized.includes('atendente')) {
    return { id: 'other', name: 'Outros assuntos', via: 'text' };
  }
  
  return null;
}

// ---------- Intenção de agendamento em linguagem natural ----------
// Complementa detectMenuOption: pedidos de agenda que não usam as palavras
// do menu ("quero agendar com o gastro", "marcar gastro", "quero fazer uma
// phmetria") entram no fluxo operacional correspondente — nunca no módulo
// legado de identificação. Perguntas informativas (preço, preparo, convênio,
// resultado) retornam null e seguem para o RAG.

const normNl = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Verbo de ação de agenda — o sinal mais forte de pedido de agendamento.
const SCHEDULE_ACTION =
  /\b(agendar|agendamento|marcar|marcacao|marcação|remarcar)\b/i;

// Verbo de intenção + substantivo de fluxo: cobre "quero fazer uma phmetria",
// "gostaria de marcar retorno", "preciso de consulta com cardiologista".
const REQUEST_VERB =
  /\b(quero|gostaria|preciso|solicito|vou|podemos|pode|posso|poderia|tem como|da para|dá para|como faco|como faço|me ajuda|me ajude|verificar|verifica|fazer|realizar|consultar)\b/i;

const EXAM_TERMS =
  /\b(exames?|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|ph[\s-]?metria|ph[\s-]?impedancia|manometria|holter|mapa|check.?up)\b/i;
const CONSULT_TERMS =
  /\b(consultas?|retorno|retornos|reconsulta|acompanhamento|retornando)\b/i;
const PROC_TERMS =
  /\b(procedimentos?|cirurgias?|cirurgico|cirúrgico|internacao|internação)\b/i;
const SPECIALIST_TERMS =
  /\b(gastro\w*|procto\w*|cardio\w*|dermat\w*|ortopedia|ortopedia|pediatria|psiquiatria|oftalm\w*|urolog\w*|oncolog\w*|nutri\w*|fisioterapia|fonoaudiologia|clinica geral|clínica geral)\b/i;
const DR_TERMS = /\b(?:dr|dra|doutor|doutora)\.?\s+[a-zà-ú]{2,}/i;
const FLOW_MENTION = new RegExp(
  `(?:${EXAM_TERMS.source}|${CONSULT_TERMS.source}|${PROC_TERMS.source}|${SPECIALIST_TERMS.source}|${DR_TERMS.source})`, 'i');

// Tópico informativo: mensagem com esses termos é dúvida/conhecimento, não
// pedido de agenda — mesmo contendo verbo de intenção ("quero saber o valor").
const SCHEDULE_INFO_TOPIC =
  /\b(valor|preco|preço|custa|custam|preparo|preparos|jejum|convenio|convênio|endereco|endereço|telefone|funcionamento|resultado|resultados|laudo|atestado|documentos?|especialidade|aceita|aceitam|cobre|cobertura|estacionamento|como funciona)\b/i;

// Pedido explícito de saber/perguntar sem verbo de ação de agenda é dúvida
// de conhecimento ("quero saber sobre a phmetria") — vai ao RAG, não ao fluxo.
const KNOWLEDGE_ASK_NL =
  /\b(queria saber|gostaria de (saber|conhecer|informar)|quero saber|quer saber|preciso saber|precisava saber|saber sobre|saber se|perguntar|me explica|me fale sobre|me conta sobre|informa[cç][a-zà-ú]*|posso saber|pode me (falar|contar|explicar)|d[uú]vida sobre|tirar uma d[uú]vida)\b/i;

// Pergunta de instrução ("como agendar?", "qual o valor?") não é pedido de
// agenda — vai ao RAG.
const LEADING_INFO_QUESTION =
  /^(como|qual|quais|quanto|qto|qt|onde|quando|por ?que|porque|quem|cujo|estou)\b/;

export function detectSchedulingIntent(message: string): MenuOption | null {
  const n = normNl(message);
  if (!n || n.length > 1000) return null;
  if (LEADING_INFO_QUESTION.test(n)) return null;

  const books = SCHEDULE_ACTION.test(n);
  if (!books) {
    if (KNOWLEDGE_ASK_NL.test(n)) return null;
    // Sem verbo de ação: exige verbo de intenção + menção a fluxo, e rejeita
    // quando o assunto é claramente informativo.
    if (!REQUEST_VERB.test(n) || !FLOW_MENTION.test(n)) return null;
    if (SCHEDULE_INFO_TOPIC.test(n)) return null;
  }

  if (EXAM_TERMS.test(n)) return { id: 'exams', name: 'Exames', via: 'text' };
  if (PROC_TERMS.test(n)) return { id: 'procedures', name: 'Procedimentos', via: 'text' };
  return { id: 'consultations', name: 'Consultas', via: 'text' };
}

// ---------- Convênio em exames ----------
// Regra obrigatória: exame por convênio exige guia médica do médico
// solicitante. A IA solicita a guia, registra o recebimento e transfere
// para atendimento humano — nunca declara aprovação do plano.
const CONVENIO_TERMS = /\b(convenio|convênio|plano de sa[uú]de)\b/i;
const CONVENIO_OPERATORS = /\b(unimed|amil|bradesco|sul\s?[aá]merica|hapvida|gndi|postal sa[uú]de|medservice|alice|careplus|uniodonto|odontoprev|sami|porto sa[uú]de)\b/i;

function detectConvenio(message: string): { name: string | null } | null {
  const op = message.match(CONVENIO_OPERATORS);
  if (op) return { name: op[0].replace(/\s+/g, ' ').trim() };
  if (!CONVENIO_TERMS.test(message)) return null;
  const named = message.match(/(?:plano\s+(?:de\s+)?sa[uú]de|convenio|convênio)\s+(?:da?\s+|do\s+|de\s+)?([a-zà-ú][a-zà-ú\s]{2,30})/i);
  return { name: named?.[1]?.trim() ?? null };
}

// Menção a convênio/plano — usada pelo attend para não desviar para o
// caminho de pergunta lateral quando o fluxo de exames precisa exigir a guia.
export function messageMentionsConvenio(message: string): boolean {
  return detectConvenio(message) !== null;
}

// Nota de disponibilidade real (XClinic + regras dinâmicas) incluída na
// solicitação da guia. A consulta não reserva nem confirma horário —
// a vaga só é confirmada pela recepção após a validação humana da guia.
const GUIDE_AVAILABILITY_NOTE = (examLabel: string, slots: Array<{ startsAt: string }>) =>
  slots.length
    ? `Sobre a agenda: encontrei horário${slots.length > 1 ? 's' : ''} compatível${slots.length > 1 ? 'eis' : ''} para ${examLabel} — o mais próximo é ${formatSlotWhen(slots[0].startsAt)}. ` +
      'A confirmação da vaga acontece somente após a validação da guia pela recepção.'
    : `Sobre a agenda: no momento não encontrei horários disponíveis para ${examLabel}. ` +
      'A guia médica continua necessária para a validação do convênio — a recepção verifica novas datas com você.';

const GUIDE_AVAILABILITY_UNKNOWN =
  'Sobre a agenda: não consegui verificar os horários agora — a recepção confirma a disponibilidade junto com a validação da guia.';

const GUIDE_REQUEST_REPLY = (convenioName: string | null, examLabel: string | null, availabilityNote?: string | null) =>
  `${examLabel ? `Anotado: ${examLabel}` : 'Entendi'}${convenioName ? ` pelo convênio ${convenioName}` : ' pelo convênio'}.\n\n` +
  (availabilityNote ? `${availabilityNote}\n\n` : '') +
  'Para realizar seu exame pelo convênio, precisamos que você envie a guia médica solicitada pelo seu médico. ' +
  'Nossa equipe encaminhará a documentação para validação junto ao seu plano de saúde.\n\n' +
  'Pode enviar a guia por aqui (foto ou PDF do documento).';

const GUIDE_RECEIVED_REPLY =
  'Recebemos sua documentação. Nossa equipe vai analisar a guia e validar a cobertura junto ao seu plano de saúde — ' +
  'assim que houver retorno da operadora, um atendente continua o atendimento com você por aqui.';

// Pergunta durante a espera da guia não é envio do documento —
// o fluxo continua aguardando (a recepção responde dúvidas pelo chat).
const GUIDE_QUESTION_RE = /[?？]\s*$|^(qual|quais|como|quando|onde|por ?que|porque|quem|posso|poderia|gostaria de saber|queria saber|d[uú]vida)\b/i;

// Modalidade declarada como particular — libera a oferta de horários
// sem perguntas adicionais (Regra D).
const PARTICULAR_RE = /\b(particular|particularmente)\b/i;
const MODALITY_QUESTION = (examLabel: string) =>
  `Anotado: ${examLabel}.\n\nSeu exame será pelo convênio ou particular?`;

export interface ClinicAttendOps {
  context?: ConsultationContext;
  agenda?: ConsultationAgendaDeps | null;
  // Injeção do catálogo de exames (testes); default = implementações reais.
  exams?: ExamAgendaOps | null;
}

// Dependências do fluxo de exames — injetáveis para testes sem banco;
// default = implementações reais de exam-agenda.
export type { ExamAgendaOps };

function examOps(attend?: ClinicAttendOps): ExamAgendaOps {
  return attend?.exams ?? defaultExamAgendaOps;
}

// ---------- Regra de modalidade (exames e consultas) ----------
// modalidades_disponiveis = modalidade_exame ∩ modalidade_medico.
// Modalidade ausente em qualquer lado → handoff para a recepção;
// nunca se presume convênio nem particular.
type WantedModality = 'particular' | 'convenio';
const wantedKey = (m: WantedModality): 'PARTICULAR' | 'CONVENIO' =>
  m === 'convenio' ? 'CONVENIO' : 'PARTICULAR';

function modalityAccepts(config: CatalogModality | null | undefined, wanted: WantedModality): boolean {
  return !!config && (config === 'AMBAS' || config === wantedKey(wanted));
}

// Modalidades que o par exame+médico aceita. Com profissionalId, a
// interseção é com aquele médico; sem ele, com os médicos configurados
// do catálogo (médicos sem configuração não são presumidos — seus
// horários são filtrados na oferta por filterExamSlotsForModality).
function examAllowedModalities(
  exam: ExamProcedureOption,
  professionals: ExamProfessionalOption[],
  professionalId?: string | null,
): { allowed: WantedModality[]; configured: boolean } {
  const examMod = exam.modalidade ?? null;
  const pool = professionalId ? professionals.filter(p => p.id === professionalId) : professionals;
  const configured = !!examMod && (
    professionalId
      ? pool.length === 1 && !!pool[0].modalidade
      : pool.some(p => !!p.modalidade)
  );
  const allowed: WantedModality[] = [];
  if (examMod) {
    for (const wanted of ['particular', 'convenio'] as const) {
      const key = wantedKey(wanted);
      const examOk = examMod === 'AMBAS' || examMod === key;
      const profOk = pool.some(p => modalityAccepts(p.modalidade, wanted));
      if (examOk && profOk) allowed.push(wanted);
    }
  }
  return { allowed, configured };
}

// Filtra horários pela modalidade escolhida: só entram slots cujo
// profissional configurado aceita a modalidade. Slot sem profissional
// identificado ou sem configuração nunca é ofertado.
function filterExamSlotsForModality(
  slots: ExamSlotOption[],
  professionals: ExamProfessionalOption[],
  wanted: WantedModality,
): ExamSlotOption[] {
  const byId = new Map(professionals.map(p => [p.id, p.modalidade ?? null]));
  return slots.filter(s => {
    if (!s.professionalId) return false;
    return modalityAccepts(byId.get(s.professionalId) ?? null, wanted);
  });
}

// Reconsulta a agenda de exames para o estado atual (mesmo exame,
// médico e modalidade particular) — usada quando as opções
// armazenadas expiraram ou o horário escolhido saiu da agenda.
// Retorna null quando a agenda não pode ser consultada (catálogo
// inacessível ou exame fora dele) — o chamador decide o fallback.
async function freshExamSlotOptions(
  attend: ClinicAttendOps | undefined,
  data: ConversationFlowState["data"],
): Promise<ExamSlotOption[] | null> {
  if (!data.examProcedureId || data.modality !== "particular") return null;
  const ops = examOps(attend);
  const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
  const exam = catalog.find(p => p.id === data.examProcedureId);
  if (!exam) return null;
  const { slots } = await offerExamSlots(attend, exam, "particular", data.professionalId ?? null, data.professionalName);
  return slots;
}

async function examSlotStillAvailable(
  attend: ClinicAttendOps | undefined,
  data: ConversationFlowState["data"],
  slotId: string,
): Promise<boolean> {
  try {
    const slots = await freshExamSlotOptions(attend, data);
    // Agenda inacessível não bloqueia — a solicitação fica PENDING
    // e a recepção confirma a vaga.
    if (slots === null) return true;
    return slots.some(s => s.id === slotId);
  } catch {
    return true;
  }
}

const MODALITY_UNCONFIGURED_REPLY =
  'Antes de continuar, preciso que a recepção verifique a configuração de modalidades desse atendimento. Vou te encaminhar para um atendente.';
const MODALITY_INCOMPATIBLE_REPLY = (examLabel: string) =>
  `Não consegui confirmar uma modalidade de atendimento compatível para ${examLabel}. Vou te encaminhar para a recepção verificar.`;

function examModalityHandoff(reply: string): FlowReply {
  return { response: reply, newState: { activeFlow: null, data: {} }, humanHandoff: true };
}

// Persiste a solicitação de exame escolhida: resolve o paciente pelo
// telefone da conversa e registra clinic_appointment_requests PENDING
// (slot + profissional + exame em attendance_context), com evento de
// auditoria REQUEST_REGISTERED — mesmo padrão do fluxo de consultas.
// Telefone pode pertencer a várias pessoas: sem identificação explícita,
// usa-se um cadastro próprio "Paciente WhatsApp" (UNVERIFIED) em vez de
// arriscar vincular a solicitação à pessoa errada. Sem telefone ou sem
// deps de agenda retorna null — o fluxo responde sem afirmar registro.
async function registerExamRequest(
  attend: ClinicAttendOps | undefined,
  chosen: { id: string; professionalId?: string | null; professionalName?: string | null },
  data: ConversationFlowState["data"],
): Promise<{ protocol: string; conflict: boolean } | null> {
  const ctx = attend?.context;
  const deps = attend?.agenda;
  const phoneDigits = (ctx?.phone ?? "").replace(/\D/g, "");
  if (!ctx || !deps || !phoneDigits) return null;
  try {
    const candidates = await deps.findPatientsByPhone(phoneDigits);
    const cpfDigits = (data.cpf ?? '').replace(/\D/g, '');
    // Identidade por documento quando informada: telefone pode ser
    // compartilhado, CPF não. O match global prefere o cadastro oficial
    // XCLINIC (paciente já cadastrado na clínica); sem ele, cadastro
    // único no telefone vale; com ambiguidade cria-se cadastro próprio.
    let patientId: string | null = null;
    if (cpfDigits && deps.findPatientsByDocument) {
      const byDocGlobal = (await deps.findPatientsByDocument(cpfDigits).catch(() => []))[0];
      if (byDocGlobal) {
        patientId = byDocGlobal.id;
        data.patientId = byDocGlobal.id;
        data.patientName = byDocGlobal.fullName;
        data.patientVerification = 'confirmado';
      }
    }
    if (!patientId && cpfDigits) {
      const byDoc = candidates.find(c => (c.document ?? '').replace(/\D/g, '') === cpfDigits);
      if (byDoc) {
        patientId = byDoc.id;
        data.patientId = byDoc.id;
        data.patientName = byDoc.fullName;
        data.patientVerification = 'confirmado';
      }
    }
    if (!patientId && candidates.length === 1) {
      patientId = candidates[0].id;
      data.patientId = patientId;
      data.patientName = candidates[0].fullName;
      data.patientVerification = data.patientVerification ?? 'pendente';
    }
    if (!patientId) {
      const created = await deps.upsertPatient({
        fullName: data.fullName ?? 'Paciente WhatsApp',
        phone: phoneDigits,
        document: cpfDigits || undefined,
      });
      patientId = created?.id ?? null;
      if (patientId) {
        data.patientId = patientId;
        data.patientName = data.fullName ?? 'Paciente WhatsApp';
      }
    }
    if (!patientId) return null;
    const modality = data.modality === "convenio" ? "CONVENIO" : "PARTICULAR";
    const request = await deps.requestAppointment({
      patientId,
      slotId: chosen.id,
      modality,
      professionalId: chosen.professionalId ?? undefined,
      idempotencyKey: `wa-exam-req:${ctx.conversationId}:${chosen.id}`,
      attendanceContext: {
        source: "whatsapp-menu",
        flow: "exams",
        exam: true,
        examProcedureId: data.examProcedureId ?? null,
        examName: data.examType ?? null,
        professionalName: chosen.professionalName ?? null,
        patientName: data.patientName ?? null,
        patientVerification: data.patientVerification ?? null,
      },
    });
    try {
      await deps.recordResult({
        sessionId: ctx.sessionId ?? ctx.ownerId,
        conversationId: ctx.conversationId,
        requestId: ctx.requestId,
        patientId,
        menuOption: "exams",
        modality,
        professionalId: chosen.professionalId ?? undefined,
        requestedSlotId: chosen.id,
        result: "REQUEST_REGISTERED",
        idempotencyKey: `wa-exam-res:${ctx.conversationId}:${chosen.id}`,
        payload: {
          requestId: request.id,
          requestStatus: request.status,
          conflict: !!request.conflict,
          examProcedureId: data.examProcedureId ?? null,
          examName: data.examType ?? null,
        },
      });
    } catch (e) {
      console.warn("[ExamFlow] recordAttendanceResult falhou:", e);
    }
    return { protocol: request.id.slice(0, 8).toUpperCase(), conflict: !!request.conflict };
  } catch {
    return null;
  }
}

// Conclusão do agendamento de exame: modalidade conhecida → registra a
// solicitação e responde com o protocolo. Compartilhado entre a escolha
// do horário (etapa 2) e a coleta de nome+CPF (etapa 4).
async function completeExamBooking(
  attend: ClinicAttendOps | undefined,
  chosen: { id: string; startsAt: string; professionalId?: string | null; professionalName?: string | null },
  data: ConversationFlowState["data"],
  state: ConversationFlowState,
): Promise<FlowReply> {
  // Regra C/D: nunca registrar solicitação sem modalidade conhecida
  // (estados anteriores à regra ou dados parciais).
  if (!data.modality) {
    data.awaitingModality = true;
    return {
      response: MODALITY_QUESTION(`${data.examType ?? 'o exame'}${data.professionalName ? ` com ${data.professionalName}` : ''}`),
      newState: { ...state, data, step: 3 },
    };
  }
  const registered = await registerExamRequest(attend, chosen, data);
  if (registered) {
    return {
      response: pendingRequestText({
        patientName: data.patientName ?? "paciente",
        kind: "exame",
        serviceLabel: data.examType ?? "exame",
        professionalName: chosen.professionalName ?? data.professionalName ?? null,
        startsAt: chosen.startsAt,
        modality: data.modality === "convenio" ? "CONVENIO" : "PARTICULAR",
        convenioName: data.convenioName ?? null,
        protocol: registered.protocol,
        conflict: registered.conflict,
      }),
      newState: { activeFlow: null, data: {} },
    };
  }
  const examLabel = `${data.examType ?? 'o exame'} em ${formatSlotWhen(chosen.startsAt)}${chosen.professionalName ? ` com ${chosen.professionalName}` : ''}`;
  return {
    response: `Anotado — a recepção confirma a vaga de ${examLabel} e passa as orientações de preparo; eles já podem te ajudar por aqui.`,
    newState: { activeFlow: null, data: {} },
  };
}

// Gate central da regra exame∩médico: retorna as modalidades válidas
// ou um FlowReply de handoff quando falta configuração ou não há
// interseção. Usado em todos os pontos do fluxo de exames.
async function examModalityGate(
  attend: ClinicAttendOps | undefined,
  procedureId: string,
  professionalId?: string | null,
): Promise<{ ok: true; allowed: WantedModality[]; exam: ExamProcedureOption; professionals: ExamProfessionalOption[] } | { ok: false; reply: FlowReply }> {
  const ops = examOps(attend);
  const [catalog, professionals] = await Promise.all([
    ops.listCatalog().catch(() => [] as ExamProcedureOption[]),
    ops.listProfessionals().catch(() => [] as ExamProfessionalOption[]),
  ]);
  const exam = catalog.find(p => p.id === procedureId);
  if (!exam) return { ok: false, reply: examModalityHandoff(MODALITY_UNCONFIGURED_REPLY) };
  const mod = examAllowedModalities(exam, professionals, professionalId);
  if (!mod.configured) return { ok: false, reply: examModalityHandoff(MODALITY_UNCONFIGURED_REPLY) };
  if (!mod.allowed.length) {
    return { ok: false, reply: examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(`${exam.name}${professionalId ? ' com o profissional informado' : ''}`)) };
  }
  return { ok: true, allowed: mod.allowed, exam, professionals };
}

// Oferta de horários de exame já filtrada pela modalidade e com o
// cabeçalho informativo quando só uma modalidade é aceita.
async function offerExamSlots(
  attend: ClinicAttendOps | undefined,
  exam: ExamProcedureOption,
  wanted: WantedModality,
  professionalId: string | null | undefined,
  professionalName: string | undefined,
): Promise<{ slots: ExamSlotOption[]; professionals: ExamProfessionalOption[] }> {
  const ops = examOps(attend);
  const professionals = await ops.listProfessionals().catch(() => [] as ExamProfessionalOption[]);
  const slots = await ops.listSlots(exam.id, 8, professionalId ?? undefined).catch(() => [] as ExamSlotOption[]);
  return { slots: filterExamSlotsForModality(slots, professionals, wanted), professionals };
}

export async function handleMenuOption(option: MenuOption, context: string[], currentState: ConversationFlowState | null = null, query: ClinicQueryFn = clinicQuery, attend?: ClinicAttendOps, triggerMessage?: string, seedData?: ConversationFlowState['data']): Promise<FlowReply> {
  try {
    // Se não há estado ativo, inicia o fluxo
    if (!currentState || !currentState.activeFlow) {
      const started = await startFlow(option.id, context, query, attend, triggerMessage, seedData);
      return started;
    }

    // Se há estado ativo, continua o fluxo
    if (currentState.activeFlow === option.id) {
      return await handleFlowContinuation(option.id, context, currentState, query, attend);
    }

    // Se o usuário mudou de fluxo, reinicia
    return await startFlow(option.id, context, query, attend, triggerMessage, seedData);

  } catch (error) {
    console.error('Menu option error:', error);
    return { 
      response: 'Desculpe, ocorreu um erro ao processar sua solicitação. Por favor, tente novamente ou solicite atendimento humano.',
      newState: currentState || { activeFlow: null, data: {} }
    };
  }
}

// Função para lidar com mensagens que não são opções de menu
export async function handleContinuationMessage(message: string, context: string[], currentState: ConversationFlowState | null, query: ClinicQueryFn = clinicQuery, attend?: ClinicAttendOps): Promise<FlowReply | null> {
  if (!currentState || !currentState.activeFlow) {
    return null; // Não há fluxo ativo, deixar o RAG/LLM normal tratar
  }

  try {
    // O fluxo de consultas tem extração própria e contextual
    // (consultation-flow.ts); o extractInfo genérico não deve sobrescrever
    // dados já coletados (ex.: "Nova Silva" não pode virar Primeira Consulta).
    const info = currentState.activeFlow === 'consultations'
      ? {}
      : extractInfo(message, currentState.activeFlow);
    const updatedData = { ...currentState.data, ...info };
    
    // A mensagem atual do usuário deve ser a última do contexto:
    // sem isso os passos liam o prompt do assistente e ignoravam a escolha.
    return await handleFlowContinuation(currentState.activeFlow, [...context, message], {
      ...currentState,
      data: updatedData
    }, query, attend);
  } catch (error) {
    console.error('Continuation error:', error);
    return null;
  }
}

async function startFlow(flow: string, context: string[], query: ClinicQueryFn, attend: ClinicAttendOps | undefined, triggerMessage?: string, seedData?: ConversationFlowState['data']): Promise<FlowReply> {
  // Exames com mensagem em linguagem natural: a própria mensagem pode já
  // conter o exame e/ou o médico ("quero marcar colonoscopia com dr X").
  // O fluxo usa o que entendeu e só pergunta o que falta.
  if (flow === 'exams') {
    return startExamFlow(triggerMessage, attend);
  }
  // Consultas com mensagem em linguagem natural: a própria mensagem pode já
  // conter modalidade, tipo, especialidade etc. O fluxo extrai o que entendeu
  // e pergunta apenas o que falta — sem reiniciar o menu.
  if (flow === 'consultations') {
    return startConsultationFlow(triggerMessage, attend, seedData);
  }
  const initialState: ConversationFlowState = {
    activeFlow: flow as ConversationFlowState['activeFlow'],
    data: {},
    lastQuestion: undefined
  };
  const response = await handleFlowStart(flow, context, query, attend);
  return { response, newState: initialState };
}

async function startConsultationFlow(triggerMessage: string | undefined, attend?: ClinicAttendOps, seedData?: ConversationFlowState['data']): Promise<FlowReply> {
  const initialData = { ...(seedData ?? {}) } as ConversationFlowState['data'];
  if (triggerMessage && triggerMessage.trim()) {
    const result = await handleConsultationMessage(
      { activeFlow: 'consultations', data: initialData, step: 1 },
      triggerMessage,
      attend?.context,
      attend?.agenda ?? null,
    );
    // Nada entendido → mantém a introdução do menu de consultas
    if (!result.newState.data.modality && (result.newState.step ?? 1) === 1) {
      return { response: `Você selecionou Consulta.\n\n${result.response}`, newState: result.newState };
    }
    return result;
  }
  return {
    response: await handleConsultationsStart([], clinicQuery),
    newState: { activeFlow: 'consultations', data: initialData, lastQuestion: undefined },
  };
}

async function handleFlowStart(flow: string, context: string[], query: ClinicQueryFn, attend?: ClinicAttendOps): Promise<string> {
  switch (flow) {
    case 'consultations':
      return await handleConsultationsStart(context, query);
    case 'procedures':
      return await handleProceduresStart(context, query);
    case 'other':
      return await handleOtherStart(context, query);
    default:
      return 'Opção não reconhecida.';
  }
}

async function handleFlowContinuation(flow: string, context: string[], state: ConversationFlowState, query: ClinicQueryFn, attend?: ClinicAttendOps): Promise<FlowReply> {
  switch (flow) {
    case 'consultations':
      return await handleConsultationMessage(state, context[context.length - 1] || '', attend?.context, attend?.agenda ?? null);
    case 'exams':
      return await handleExamsContinuation(context, state, query, attend);
    case 'procedures':
      return await handleProceduresContinuation(context, state, query);
    case 'other':
      return await handleOtherContinuation(context, state, query);
    default:
      return { response: 'Fluxo não reconhecido.', newState: state };
  }
}

// "2026-12-04T19:00:00+00:00" → "04/12 (sexta-feira) às 16:00" — o instante
// é sempre UTC no banco; a exibição converte para o fuso da clínica.
function formatSlotWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Belem",
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    hour12: false, weekday: "long",
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("day")}/${get("month")} (${get("weekday")}) às ${get("hour")}:${get("minute")}`;
}

const EXAM_UNAVAILABLE = 'No momento não encontrei horários disponíveis para este exame. A recepção pode verificar outras datas e os detalhes — eles já podem te ajudar por aqui.';

// ---------- Mensagem genérica de agenda ("Agendar", "Quero marcar") ----------
// Reconhece mensagens compostas SÓ por palavras de confirmação/ação de
// agenda — sem substantivo de serviço. "Agendar" durante o fluxo de
// exames é continuação do exame já selecionado, nunca troca para
// Consultas. Qualquer substantivo ("exame", "consulta", "colonoscopia")
// tira a mensagem do conjunto e segue a detecção normal de serviço.
const GENERIC_ACK_TOKENS = new Set([
  "agendar", "agendamento", "agende", "agenda", "marcar", "marcacao", "marca",
  "marque", "realizar", "fazer", "quero", "gostaria", "desejo", "preciso",
  "pode", "podem", "vamos", "sim", "nao", "pode ser", "ok", "certo", "claro",
  "perfeito", "combinado", "fechado", "bora", "isso", "show", "blz", "beleza",
  "uhum", "aham", "positivo", "confirma", "confirmar", "confirmo", "segue",
  "por", "favor", "pfv", "ai", "la", "agora", "entao", "ja", "ta", "bom",
  "manda", "ver", "vai", "ser", "de", "do", "da", "o", "a", "um", "uma",
  "pro", "pra", "me", "te", "nos", "e", "ja", "pf",
]);
export function isGenericScheduleAck(message: string): boolean {
  const tokens = message
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length || tokens.length > 8) return false;
  return tokens.every(t => GENERIC_ACK_TOKENS.has(t));
}

// Lista numerada de exames — o número apresentado é o índice da
// página em data.examOptions (paginação abaixo); o id do catálogo
// viaja junto.
const examOptionsOf = (catalog: ExamProcedureOption[]) =>
  catalog.map(e => ({ id: e.id, name: e.name }));

// ---------- Paginação da lista de exames (5 por página) ----------
// examOptions permanece o catálogo completo; examPage só marca qual
// fatia está visível. A numeração reinicia em 1 a cada página e a
// seleção por número resolve o id real via examOptions — nunca o
// índice da página nem do array.
const EXAM_PAGE_SIZE = 5;

type ExamListEntry = { id: string; name: string };

const examPageCount = (options: ExamListEntry[]) =>
  Math.max(1, Math.ceil(options.length / EXAM_PAGE_SIZE));

const clampExamPage = (page: number | undefined, options: ExamListEntry[]) =>
  Math.min(Math.max(0, page ?? 0), examPageCount(options) - 1);

// Linhas de itens + navegação de UMA página: itens 1️⃣-5️⃣ reiniciando;
// "9️⃣ Próxima página" só quando não é a última; "0️⃣ Voltar" só quando
// há mais de uma página (<=5 exames = formato antigo, sem navegação).
function examPageLines(options: ExamListEntry[], page = 0): string[] {
  const p = clampExamPage(page, options);
  const items = options.slice(p * EXAM_PAGE_SIZE, p * EXAM_PAGE_SIZE + EXAM_PAGE_SIZE);
  const lines = items.map((e, i) => `${i + 1}️⃣ ${e.name}`);
  const pages = examPageCount(options);
  if (pages > 1) {
    if (p < pages - 1) lines.push('9️⃣ Próxima página');
    lines.push('0️⃣ Voltar');
  }
  return lines;
}

// Bloco numerado de uma página com o indicador "Página X de Y" ao final
// — usado nas listas embutidas nos textos de introdução do fluxo.
function numberedExamPageList(options: ExamListEntry[], page = 0): string {
  const p = clampExamPage(page, options);
  const lines = examPageLines(options, p);
  if (examPageCount(options) > 1) lines.push(`Página ${p + 1} de ${examPageCount(options)}`);
  return lines.join('\n');
}

// Resposta de troca de página — cabeçalho "Exames disponíveis —
// Página X de Y" no formato da especificação (o indicador não repete
// no rodapé).
function examPageTurnReply(options: ExamListEntry[], page: number): string {
  const p = clampExamPage(page, options);
  return `Exames disponíveis — Página ${p + 1} de ${examPageCount(options)}\n\n${examPageLines(options, p).join('\n')}`;
}

// Escolha por número de uma lista já apresentada — resolve sempre o
// id real do catálogo; número fora da faixa da página atual retorna
// null (nunca seleciona exame de outra página por engano).
function examByPresentedNumber(
  data: ConversationFlowState["data"],
  catalog: ExamProcedureOption[],
  message: string,
): ExamProcedureOption | null {
  const pick = message.trim();
  if (!/^\d{1,2}$/.test(pick) || !data.examOptions?.length) return null;
  const page = clampExamPage(data.examPage, data.examOptions);
  const n = parseInt(pick, 10);
  const pageSize = Math.min(EXAM_PAGE_SIZE, data.examOptions.length - page * EXAM_PAGE_SIZE);
  if (n < 1 || n > pageSize) return null;
  const opt = data.examOptions[page * EXAM_PAGE_SIZE + n - 1];
  if (!opt) return null;
  return catalog.find(p => p.id === opt.id) ?? { id: opt.id, name: opt.name };
}

// Início do fluxo de exames. A mensagem que disparou o fluxo pode já
// trazer exame e/ou médico — extrai ambos, aplica a regra de
// modalidade (exame ∩ médico) e só pergunta o que estiver faltando.
// Modalidade não configurada ou interseção vazia → handoff humano.
async function startExamFlow(triggerMessage?: string, attend?: ClinicAttendOps): Promise<FlowReply> {
  const ops = examOps(attend);
  const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
  const msg = triggerMessage?.trim() ?? '';
  const convenio = msg ? detectConvenio(msg) : null;
  if (!catalog.length) {
    if (convenio) {
      return {
        response: GUIDE_REQUEST_REPLY(convenio.name, null),
        newState: { activeFlow: 'exams', data: { modality: 'convenio', convenioName: convenio.name ?? undefined, examGuideStatus: 'awaiting' }, step: 3 },
      };
    }
    return {
      response: storeConfigured()
        ? 'Não há exames com horários na agenda no momento. Por favor, entre em contato com a recepção para verificar os próximos horários.'
        : 'Desculpe, não foi possível consultar os exames disponíveis no momento. A recepção precisa verificar; solicite atendimento humano.',
      newState: { activeFlow: 'exams', data: {}, step: 1 },
    };
  }

  if (msg) {
    const [matchResult, professionals] = await Promise.all([
      Promise.resolve(matchExamProcedureOptions(msg, catalog)),
      ops.listProfessionals().catch(() => [] as ExamProfessionalOption[]),
    ]);
    const match = matchResult.kind === "unique" ? matchResult.exam : null;
    const professional = matchExamProfessional(msg, professionals);
    // Convênio declarado na abertura sem exame: coleta o exame que
    // falta primeiro — a guia só é exigida depois, quando a agenda
    // puder ser verificada e a modalidade conferida.
    if (convenio && !match) {
      return {
        response: `Entendi: exame${professional ? ` com ${professional.name}` : ''} pelo convênio${convenio.name ? ` ${convenio.name}` : ''}.\n\n` +
          `Qual exame você deseja agendar?\n\n${numberedExamPageList(examOptionsOf(catalog), 0)}\n\nDigite o número ou o nome do exame desejado.`,
        newState: {
          activeFlow: 'exams',
          data: {
            professionalId: professional?.id ?? null,
            professionalName: professional?.name,
            modality: 'convenio',
            convenioName: convenio.name ?? undefined,
            examOptions: examOptionsOf(catalog),
            examPage: 0,
          },
          step: 1,
        },
      };
    }
    if (matchResult.kind === "ambiguous") {
      const options = matchResult.options;
      return {
        response: `Encontrei mais de um exame parecido. Qual deles você deseja?\n\n${numberedExamPageList(examOptionsOf(options), 0)}\n\nDigite o número ou o nome do exame desejado.`,
        newState: {
          activeFlow: 'exams',
          data: { examOptions: examOptionsOf(options), examPage: 0, ...(professional ? { professionalId: professional.id, professionalName: professional.name } : {}) },
          step: 1,
        },
      };
    }
    if (match) {
      const examLabel = `${match.name}${professional ? ` com ${professional.name}` : ''}`;
      // Regra de modalidade: exame ∩ médico. Sem configuração ou sem
      // interseção → handoff; uma única modalidade → segue direto;
      // ambas → pergunta convênio/particular (Regra C).
      const gate = examAllowedModalities(match, professionals, professional?.id ?? null);
      if (!gate.configured) return examModalityHandoff(MODALITY_UNCONFIGURED_REPLY);
      if (!gate.allowed.length) {
        return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(examLabel));
      }
      const allowParticular = gate.allowed.includes('particular');
      const allowConvenio = gate.allowed.includes('convenio');

      // Convênio declarado: só segue para a guia quando a interseção
      // aceita convênio; caso contrário, handoff (não presumir).
      if (convenio) {
        if (!allowConvenio) return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(examLabel));
        const { slots: probe } = await offerExamSlots(attend, match, 'convenio', professional?.id ?? null, professional?.name);
        const availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, probe);
        return {
          response: GUIDE_REQUEST_REPLY(convenio.name, examLabel, availabilityNote),
          newState: {
            activeFlow: 'exams',
            data: {
              examProcedureId: match.id,
              examType: match.name,
              professionalId: professional?.id ?? null,
              professionalName: professional?.name,
              modality: 'convenio',
              convenioName: convenio.name ?? undefined,
              examGuideStatus: 'awaiting',
            },
            step: 3,
          },
        };
      }

      // Somente convênio aceito → guia obrigatória sem pergunta.
      if (allowConvenio && !allowParticular) {
        const { slots: probe } = await offerExamSlots(attend, match, 'convenio', professional?.id ?? null, professional?.name);
        const availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, probe);
        return {
          response: `Esse exame é atendido somente por convênio.\n\n` +
            GUIDE_REQUEST_REPLY(null, examLabel, availabilityNote),
          newState: {
            activeFlow: 'exams',
            data: {
              examProcedureId: match.id,
              examType: match.name,
              professionalId: professional?.id ?? null,
              professionalName: professional?.name,
              modality: 'convenio',
              examGuideStatus: 'awaiting',
            },
            step: 3,
          },
        };
      }

      // Ambas as modalidades aceitas: pergunta só quando o paciente
      // não declarou particular; "particular" explícito libera direto.
      if (allowParticular && allowConvenio && !PARTICULAR_RE.test(msg)) {
        return {
          response: MODALITY_QUESTION(examLabel),
          newState: {
            activeFlow: 'exams',
            data: {
              examProcedureId: match.id,
              examType: match.name,
              professionalId: professional?.id ?? null,
              professionalName: professional?.name,
              awaitingModality: true,
            },
            step: 3,
          },
        };
      }

      // Somente particular (ou particular declarado com ambas):
      // fluxo particular homologado, sem guia.
      const { slots } = await offerExamSlots(attend, match, 'particular', professional?.id ?? null, professional?.name);
      if (!slots.length) {
        return { response: `${match.name}: ${EXAM_UNAVAILABLE}`, newState: { activeFlow: null, data: {} } };
      }
      const shown = slots.slice(0, 5);
      const options = shown.map((s, i) =>
        `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
      const onlyNote = allowParticular && !allowConvenio ? 'Esse exame é atendido somente como particular.\n\n' : '';
      return {
        response: `${onlyNote}Encontrei horários para ${match.name}:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
        newState: {
          activeFlow: 'exams',
          data: {
            examProcedureId: match.id,
            examType: match.name,
            professionalId: professional?.id ?? null,
            professionalName: professional?.name,
            modality: 'particular',
            slotOptions: shown.map(s => ({ id: s.id, startsAt: s.startsAt, professionalName: s.professionalName, professionalId: s.professionalId ?? null })),
            slotOptionsAt: Date.now(),
          },
          step: 2,
        },
      };
    }
    if (professional) {
      // Médico informado sem exame: preserva o profissional e pergunta
      // somente qual exame deseja — não repete o que já foi dito.
      return {
        response: `Entendi: exame com ${professional.name}.\n\nQual exame você deseja agendar?\n\n${numberedExamPageList(examOptionsOf(catalog), 0)}\n\nDigite o número ou o nome do exame desejado.`,
        newState: {
          activeFlow: 'exams',
          data: { professionalId: professional.id, professionalName: professional.name, examOptions: examOptionsOf(catalog), examPage: 0 },
          step: 1,
        },
      };
    }
  }

  return {
    response: `Na nossa agenda, estes são os exames que podemos verificar:\n\n${numberedExamPageList(examOptionsOf(catalog), 0)}\n\nDigite o número ou o nome do exame desejado.`,
    newState: { activeFlow: 'exams', data: { examOptions: examOptionsOf(catalog), examPage: 0 }, step: 1 },
  };
}

async function handleExamsContinuation(context: string[], state: ConversationFlowState, _query?: ClinicQueryFn, attend?: ClinicAttendOps): Promise<FlowReply> {
  const lastMessage = context[context.length - 1] || '';
  const data = { ...state.data };
  const step = state.step ?? 1;
  const ops = examOps(attend);

  // Convênio — etapa obrigatória da guia médica. Enquanto aguardando,
  // qualquer mensagem que não seja pergunta é tratada como envio da
  // documentação: confirma o recebimento e transfere para a recepção
  // (a IA nunca declara aprovação do plano).
  if (data.modality === 'convenio' && data.examGuideStatus === 'awaiting') {
    // Repetir a menção ao convênio não é envio da guia — continua aguardando.
    // "Agendar"/"Quero marcar" tampouco é documento: reexibe a pendência.
    if (GUIDE_QUESTION_RE.test(lastMessage.trim()) || detectConvenio(lastMessage) || isGenericScheduleAck(lastMessage)) {
      return {
        response: 'Sem problema — pode tirar sua dúvida por aqui. Quando puder, envie a guia médica do exame (foto ou PDF) para seguirmos com a validação junto ao plano.',
        newState: { ...state, data },
      };
    }
    return {
      response: GUIDE_RECEIVED_REPLY,
      newState: { activeFlow: null, data: {} },
      humanHandoff: true,
    };
  }
  // Modalidade pendente (Regra C): exame e médico já identificados,
  // falta saber se é convênio ou particular. A resposta decide o
  // caminho — convênio segue para a guia obrigatória; particular
  // libera a oferta de horários. Qualquer outra resposta repete a
  // pergunta sem perder exame, médico nem o estado do fluxo.
  // "Agendar"/"Quero marcar" durante o fluxo de exames é confirmação do
  // exame já selecionado — nunca troca para Consultas. Com exame
  // identificado, a mensagem só reexibe a próxima pergunta pendente.
  const genericAck = isGenericScheduleAck(lastMessage) && !!data.examProcedureId;
  if (data.awaitingModality) {
    const msg = lastMessage.trim();
    const conv = detectConvenio(msg);
    const isParticular = !conv && PARTICULAR_RE.test(msg);
    if (!conv && !isParticular) {
      // Pode ser a troca do exame — atualiza exame/médico e aplica o
      // gate de modalidade antes de reperguntar. Seleção por número
      // usa a lista numerada já apresentada (examOptions → id real).
      const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
      const numbered = examByPresentedNumber(data, catalog, msg);
      const matchRes = numbered
        ? { kind: "unique" as const, exam: numbered }
        : matchExamProcedureOptions(msg, catalog);
      if (matchRes.kind === "ambiguous") {
        return {
          response: `Encontrei mais de um exame parecido. Qual deles você deseja?\n\n${numberedExamPageList(examOptionsOf(matchRes.options), 0)}\n\nDigite o número ou o nome do exame desejado.`,
          newState: { ...state, data: { ...data, examOptions: examOptionsOf(matchRes.options), examPage: 0 }, step: 1 },
        };
      }
      const other = matchRes.kind === "unique" ? matchRes.exam : null;
      if (other && other.id !== data.examProcedureId) {
        const gate = await examModalityGate(attend, other.id, data.professionalId ?? null);
        if (!gate.ok) return gate.reply;
        data.examProcedureId = other.id;
        data.examType = other.name;
        data.slotOptions = undefined;
        data.slotOptionsAt = undefined;
        const professionals = await ops.listProfessionals().catch(() => [] as ExamProfessionalOption[]);
        const prof = matchExamProfessional(msg, professionals);
        if (prof) {
          data.professionalId = prof.id;
          data.professionalName = prof.name;
        }
        // Gate com o médico eventualmente atualizado na mensagem.
        const gate2 = await examModalityGate(attend, other.id, data.professionalId ?? null);
        if (!gate2.ok) return gate2.reply;
        if (gate2.allowed.length === 1) {
          // Uma única modalidade aceita — segue direto, sem pergunta.
          const only = gate2.allowed[0];
          delete data.awaitingModality;
          if (only === 'particular') {
            data.modality = 'particular';
            const { slots } = await offerExamSlots(attend, other, 'particular', data.professionalId ?? null, data.professionalName);
            if (!slots.length) {
              return { response: `${other.name}: ${EXAM_UNAVAILABLE}`, newState: { activeFlow: null, data: {} } };
            }
            const shown = slots.slice(0, 5);
            const options = shown.map((s, i) =>
              `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
            data.slotOptions = shown.map(s => ({ id: s.id, startsAt: s.startsAt, professionalName: s.professionalName, professionalId: s.professionalId ?? null }));
            data.slotOptionsAt = Date.now();
            return {
              response: `Entendi: particular.\n\nEncontrei horários para ${other.name}:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
              newState: { ...state, data, step: 2 },
            };
          }
          data.modality = 'convenio';
          data.examGuideStatus = 'awaiting';
          const examLabel = `${other.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`;
          const { slots: probe } = await offerExamSlots(attend, other, 'convenio', data.professionalId ?? null, data.professionalName);
          return {
            response: `Esse exame é atendido somente por convênio.\n\n` +
              GUIDE_REQUEST_REPLY(data.convenioName ?? null, examLabel, GUIDE_AVAILABILITY_NOTE(examLabel, probe)),
            newState: { ...state, data, step: 3 },
          };
        }
        return {
          response: MODALITY_QUESTION(`${other.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`),
          newState: { ...state, data, step: 3 },
        };
      }
      // "Agendar" e afins confirmam a continuação do exame selecionado.
      if (genericAck) {
        return {
          response: `Vamos continuar com o agendamento de ${data.examType ?? 'o exame'}.\n\n` +
            MODALITY_QUESTION(`${data.examType ?? 'o exame'}${data.professionalName ? ` com ${data.professionalName}` : ''}`),
          newState: { ...state, data },
        };
      }
      return {
        response: 'Não entendi — seu exame será pelo convênio ou particular?',
        newState: { ...state, data },
      };
    }
    delete data.awaitingModality;
    // Gate de modalidade para a escolha declarada: a modalidade tem
    // que estar na interseção exame∩médico — nunca presumir.
    const chosen: WantedModality = conv ? 'convenio' : 'particular';
    let gateExam: ExamProcedureOption | undefined;
    if (data.examProcedureId) {
      const gate = await examModalityGate(attend, data.examProcedureId, data.professionalId ?? null);
      if (!gate.ok) return gate.reply;
      if (!gate.allowed.includes(chosen)) {
        return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(
          `${data.examType ?? 'o exame'}${data.professionalName ? ` com ${data.professionalName}` : ''}`,
        ));
      }
      gateExam = gate.exam;
    }
    if (isParticular) {
      data.modality = 'particular';
      const { slots } = gateExam
        ? await offerExamSlots(attend, gateExam, 'particular', data.professionalId ?? null, data.professionalName)
        : { slots: [] as ExamSlotOption[] };
      if (!slots.length) {
        return {
          response: `${data.examType ?? 'Exame'}: ${EXAM_UNAVAILABLE}`,
          newState: { activeFlow: null, data: {} },
        };
      }
      const shown = slots.slice(0, 5);
      const options = shown.map((s, i) =>
        `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
      data.slotOptions = shown.map(s => ({ id: s.id, startsAt: s.startsAt, professionalName: s.professionalName, professionalId: s.professionalId ?? null }));
      data.slotOptionsAt = Date.now();
      return {
        response: `Entendi: particular.\n\nEncontrei horários para ${data.examType}:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
        newState: { ...state, data, step: 2 },
      };
    }
    // Convênio — Regra B: consulta a agenda real e exige a guia.
    // (conv é não-nulo aqui: sem convênio e sem "particular" o bloco
    // acima já teria retornado a repergunta.)
    data.modality = 'convenio';
    data.convenioName = conv?.name ?? undefined;
    data.examGuideStatus = 'awaiting';
    const examLabel = data.examType
      ? `${data.examType}${data.professionalName ? ` com ${data.professionalName}` : ''}`
      : null;
    let availabilityNote: string | null = null;
    if (data.slotOptions?.length && examLabel) {
      availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, data.slotOptions);
    } else if (data.examProcedureId && examLabel) {
      const exam = gateExam
        ?? (await ops.listCatalog().catch(() => [] as ExamProcedureOption[])).find(p => p.id === data.examProcedureId);
      if (exam) {
        const { slots: probe } = await offerExamSlots(attend, exam, 'convenio', data.professionalId ?? null, data.professionalName);
        availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, probe);
      } else {
        availabilityNote = GUIDE_AVAILABILITY_UNKNOWN;
      }
    }
    return {
      response: GUIDE_REQUEST_REPLY(conv?.name ?? null, examLabel, availabilityNote),
      newState: { ...state, data, step: 3 },
    };
  }
  // Identificação do paciente (nome + CPF) antes de registrar a
  // solicitação de exame — telefone não é identidade: sem nome/CPF o
  // cadastro ficaria "Paciente WhatsApp" UNVERIFIED e a confirmação
  // automática nunca aconteceria. Dados podem chegar em mensagens
  // separadas; o estado acumula o que já foi informado.
  if (data.awaitingPatientData) {
    if (/^(cancelar|desistir|sair|parar|menu)\b/.test(lastMessage.trim().toLowerCase())) {
      return {
        response: 'Solicitação de exame cancelada. Se quiser recomeçar, é só me chamar no menu. Obrigado!',
        newState: { activeFlow: null, data: {} },
      };
    }
    const { cpf, rest } = extractCpf(lastMessage);
    if (cpf) {
      if (!isValidCpf(cpf)) {
        return {
          response: 'Esse CPF não parece válido — confira os números e informe novamente.',
          newState: { ...state, data },
        };
      }
      data.cpf = cpf;
    }
    const name = rest.replace(/\s+/g, ' ').trim();
    const nameTokens = name.split(/\s+/).filter(t => /[\p{L}]/u.test(t));
    if (nameTokens.length >= 2) data.fullName = name;
    if (!data.fullName || !data.cpf) {
      const missing = [!data.fullName && 'nome completo', !data.cpf && 'CPF'].filter(Boolean).join(' e ');
      return {
        response: `Para concluir o agendamento do exame, ainda preciso do seu ${missing}.`,
        newState: { ...state, data },
      };
    }
    const chosen = (data.slotOptions ?? []).find(s => s.id === data.chosenSlotId) ?? null;
    if (!chosen) {
      // Estado inconsistente (opções expiraram/limparam) — volta à etapa 1.
      return {
        response: 'Não consegui recuperar o horário escolhido. Por favor, informe novamente qual exame deseja agendar.',
        newState: { activeFlow: 'exams', data: { ...data, awaitingPatientData: undefined, chosenSlotId: undefined, slotOptions: undefined }, step: 1 },
      };
    }
    return completeExamBooking(attend, chosen, data, state);
  }
  // Convênio mencionado em qualquer etapa do fluxo de exames: suspende a
  // coleta/oferta e exige a guia — exame, médico e dados já informados
  // ficam preservados no estado para a recepção. Sem exame identificado,
  // coleta o dado que falta primeiro (a guia só é exigida depois).
  const convenio = detectConvenio(lastMessage);
  if (convenio && data.modality !== 'convenio') {
    data.modality = 'convenio';
    data.convenioName = convenio.name ?? undefined;
    const examLabel = data.examType
      ? `${data.examType}${data.professionalName ? ` com ${data.professionalName}` : ''}`
      : null;
    // Regra de modalidade: convênio só é aceito se estiver na
    // interseção exame∩médico — caso contrário, handoff.
    if (data.examProcedureId) {
      const gate = await examModalityGate(attend, data.examProcedureId, data.professionalId ?? null);
      if (!gate.ok) return gate.reply;
      if (!gate.allowed.includes('convenio')) {
        return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(examLabel ?? 'o exame'));
      }
    }
    if (!examLabel) {
      const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
      return {
        response: `Entendi: exame pelo convênio${convenio.name ? ` ${convenio.name}` : ''}.\n\n` +
          (catalog.length
            ? `Qual exame você deseja agendar?\n\n${numberedExamPageList(examOptionsOf(catalog), 0)}\n\nDigite o número ou o nome do exame desejado.`
            : 'Qual exame você deseja agendar? A recepção confirma os detalhes com você.'),
        newState: { ...state, data: { ...data, examOptions: catalog.length ? examOptionsOf(catalog) : undefined, examPage: catalog.length ? 0 : undefined }, step: 1 },
      };
    }
    data.examGuideStatus = 'awaiting';
    // Consulta a agenda real quando o exame já foi identificado: horários
    // já apresentados (etapa 2) contam como disponibilidade; caso
    // contrário consulta o XClinic com os filtros do estado — filtrados
    // pela modalidade convênio (só profissionais que a aceitam).
    let availabilityNote: string | null = null;
    if (data.slotOptions?.length) {
      availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, data.slotOptions);
    } else if (data.examProcedureId) {
      const exam = (await ops.listCatalog().catch(() => [] as ExamProcedureOption[])).find(p => p.id === data.examProcedureId);
      if (exam) {
        const { slots: probe } = await offerExamSlots(attend, exam, 'convenio', data.professionalId ?? null, data.professionalName);
        availabilityNote = GUIDE_AVAILABILITY_NOTE(examLabel, probe);
      } else {
        availabilityNote = GUIDE_AVAILABILITY_UNKNOWN;
      }
    }
    return {
      response: GUIDE_REQUEST_REPLY(convenio.name, examLabel, availabilityNote),
      newState: { ...state, data, step: 3 },
    };
  }
  if (!data.modality && /\b(particular|particularmente)\b/i.test(lastMessage)) {
    data.modality = 'particular';
  }

  // Etapa 2 — paciente já escolheu o exame e recebeu horários: número
  // escolhe o horário; outro nome de exame troca o exame; texto livre
  // repete as opções.
  if (step >= 2 && data.examProcedureId && data.slotOptions?.length) {
    // Opções de horário têm validade curta: estado retomado após o TTL
    // reconsulta a agenda autorizada em vez de reapresentar horários
    // possivelmente ocupados como se fossem atuais.
    if (!data.slotOptionsAt || Date.now() - data.slotOptionsAt > SLOT_OPTIONS_TTL_MS) {
      const fresh = await freshExamSlotOptions(attend, data);
      // Agenda inacessível: mantém as opções armazenadas — nunca
      // apresenta lista vazia nem encerra o fluxo por falha de leitura.
      if (fresh === null) {
        // segue com as opções atuais
      } else if (!fresh.length) {
        return { response: `${data.examType ?? 'Exame'}: ${EXAM_UNAVAILABLE}`, newState: { activeFlow: null, data: {} } };
      } else {
        data.slotOptions = fresh.slice(0, 5).map(s => ({
          id: s.id, startsAt: s.startsAt, professionalName: s.professionalName, professionalId: s.professionalId ?? null,
        }));
        data.slotOptionsAt = Date.now();
      }
    }
    const pick = lastMessage.trim();
    const idx = /^\d+$/.test(pick) ? parseInt(pick, 10) - 1 : -1;
    const chosen = idx >= 0 ? data.slotOptions[idx] : null;
    if (chosen) {
      // Revalida o horário escolhido contra a agenda atual antes de
      // registrar a solicitação: slot removido/ocupado não pode gerar
      // solicitação — a lista é renovada e o paciente escolhe de novo.
      if (!(await examSlotStillAvailable(attend, data, chosen.id))) {
        const fresh = await freshExamSlotOptions(attend, data);
        if (fresh === null) {
          // Agenda inacessível na revalidação — segue com a opção
          // armazenada (a solicitação fica PENDING para a recepção).
        } else if (!fresh.length) {
          return { response: `${data.examType ?? 'Exame'}: ${EXAM_UNAVAILABLE}`, newState: { activeFlow: null, data: {} } };
        } else {
          data.slotOptions = fresh.slice(0, 5).map(s => ({
            id: s.id, startsAt: s.startsAt, professionalName: s.professionalName, professionalId: s.professionalId ?? null,
          }));
          data.slotOptionsAt = Date.now();
          const options = data.slotOptions
            .map((s, i) => `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
          return {
            response: `O horário escolhido não está mais disponível. Estes são os horários atuais para ${data.examType ?? 'o exame'}:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
            newState: { ...state, data },
          };
        }
      }
      // Regra C/D: nunca registrar solicitação sem modalidade conhecida
      // (estados anteriores à regra ou dados parciais).
      if (!data.modality) {
        data.awaitingModality = true;
        return {
          response: MODALITY_QUESTION(`${data.examType ?? 'o exame'}${data.professionalName ? ` com ${data.professionalName}` : ''}`),
          newState: { ...state, data, step: 3 },
        };
      }
      // Identificação obrigatória antes de registrar: nome completo +
      // CPF. O horário escolhido fica guardado e a coleta acontece na
      // etapa seguinte (awaitingPatientData).
      if (!data.fullName || !data.cpf) {
        data.chosenSlotId = chosen.id;
        data.awaitingPatientData = true;
        return {
          response: `Para concluir o agendamento de ${data.examType ?? 'exame'} em ${formatSlotWhen(chosen.startsAt)}${chosen.professionalName ? ` com ${chosen.professionalName}` : ''}, informe seu nome completo e CPF.`,
          newState: { ...state, data, step: 4 },
        };
      }
      return completeExamBooking(attend, chosen, data, state);
    }
    const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
    const numbered = examByPresentedNumber(data, catalog, lastMessage);
    const matchRes = numbered
      ? { kind: "unique" as const, exam: numbered }
      : matchExamProcedureOptions(lastMessage, catalog);
    if (matchRes.kind === "ambiguous") {
      return {
        response: `Encontrei mais de um exame parecido. Qual deles você deseja?\n\n${numberedExamPageList(examOptionsOf(matchRes.options), 0)}\n\nDigite o número ou o nome do exame desejado.`,
        newState: { ...state, data: { ...data, examOptions: examOptionsOf(matchRes.options), examPage: 0 } },
      };
    }
    const other = matchRes.kind === "unique" ? matchRes.exam : null;
    if (!other || other.id === data.examProcedureId) {
      const options = data.slotOptions.slice(0, 5)
        .map((s, i) => `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
      const lead = genericAck ? `Vamos continuar com o agendamento de ${data.examType ?? 'o exame'}.\n\n` : "";
      return {
        response: `${lead}Para ${data.examType ?? 'o exame'}, os horários são:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
        newState: { ...state, data },
      };
    }
    // Paciente trocou de exame — segue para a etapa 1 com o novo nome.
  }

  // Etapa 1 — identificar o exame na resposta do paciente. A escolha
  // pode vir por número (lista numerada persistida em examOptions),
  // por nome (match único) ou gerar desambiguação quando há mais de
  // um candidato. "Agendar" genérico com exame já identificado
  // preserva o exame em vez de pedir a escolha de novo.
  const catalog = await ops.listCatalog().catch(() => [] as ExamProcedureOption[]);
  // Paginação da lista de exames — "9" avança, "0" volta ao menu
  // principal. Só vale enquanto a tela de exames está visível (etapa 1
  // sem horários oferecidos e lista >5); nunca vira seleção de exame
  // nem resposta de modalidade/horário.
  if (step === 1 && !data.slotOptions?.length && (data.examOptions?.length ?? 0) > EXAM_PAGE_SIZE) {
    const navPick = lastMessage.trim();
    const pages = examPageCount(data.examOptions!);
    const page = clampExamPage(data.examPage, data.examOptions!);
    if (navPick === '9') {
      const next = Math.min(page + 1, pages - 1);
      return {
        response: examPageTurnReply(data.examOptions!, next),
        newState: { ...state, data: { ...data, examPage: next }, step: 1 },
      };
    }
    if (navPick === '0') {
      return { response: MAIN_MENU_REPLY, newState: { activeFlow: null, data: {} } };
    }
  }
  const numbered = examByPresentedNumber(data, catalog, lastMessage);
  const matchRes = numbered
    ? { kind: "unique" as const, exam: numbered }
    : matchExamProcedureOptions(lastMessage, catalog);
  if (matchRes.kind === "ambiguous") {
    return {
      response: `Encontrei mais de um exame parecido. Qual deles você deseja?\n\n${numberedExamPageList(examOptionsOf(matchRes.options), 0)}\n\nDigite o número ou o nome do exame desejado.`,
      newState: { ...state, data: { ...data, examOptions: examOptionsOf(matchRes.options), examPage: 0 }, step: 1 },
    };
  }
  let match = matchRes.kind === "unique" ? matchRes.exam : null;
  if (!match && data.examProcedureId && isGenericScheduleAck(lastMessage)) {
    match = catalog.find(p => p.id === data.examProcedureId) ?? null;
  }
  // Profissional pedido na abertura do fluxo ("exame com dr X") ou
  // mencionado agora ("colonoscopia com dr X") — preservado no estado
  // e usado para filtrar a agenda.
  const professionals = await ops.listProfessionals().catch(() => [] as ExamProfessionalOption[]);
  const mentioned = matchExamProfessional(lastMessage, professionals);
  if (mentioned) {
    data.professionalId = mentioned.id;
    data.professionalName = mentioned.name;
  }
  if (!match) {
    // Re-lista respeita a página que o paciente estava vendo — a
    // navegação (examPage) é preservada no estado.
    const reListPage = clampExamPage(data.examPage, catalog);
    return {
      response: catalog.length
        ? `Não identifiquei o exame. Na nossa agenda, estes são os exames que podemos verificar:\n\n${numberedExamPageList(catalog, reListPage)}\n\nDigite o número ou o nome do exame desejado.`
        : 'Para agendar um exame, por favor entre em contato com a recepção para verificar disponibilidade e orientações.',
      newState: catalog.length
        ? { ...state, data: { ...data, examOptions: examOptionsOf(catalog), examPage: reListPage }, step: 1 }
        : { activeFlow: null, data: {} },
    };
  }

  data.examProcedureId = match.id;
  data.examType = match.name;

  // Gate de modalidade exame∩médico — sem configuração ou sem
  // interseção → handoff; uma única modalidade → segue direto;
  // ambas → pergunta (Regra C) ou modalidade já declarada.
  const gate = examAllowedModalities(match, professionals, data.professionalId ?? null);
  if (!gate.configured) return examModalityHandoff(MODALITY_UNCONFIGURED_REPLY);
  if (!gate.allowed.length) {
    return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(
      `${match.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`,
    ));
  }
  const allowParticular = gate.allowed.includes('particular');
  const allowConvenio = gate.allowed.includes('convenio');
  const declared = data.modality === 'convenio' || data.modality === 'particular' ? data.modality : null;

  // Modalidade declarada fora da interseção → handoff (não presumir).
  if (declared === 'convenio' && !allowConvenio) {
    return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(`${match.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`));
  }
  if (declared === 'particular' && !allowParticular) {
    return examModalityHandoff(MODALITY_INCOMPATIBLE_REPLY(`${match.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`));
  }

  // Ambas aceitas e nada declarado → pergunta convênio/particular.
  if (!declared && allowParticular && allowConvenio) {
    data.awaitingModality = true;
    return {
      response: MODALITY_QUESTION(`${match.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`),
      newState: { ...state, data, step: 3 },
    };
  }

  // Convênio (declarado ou única modalidade aceita): agenda real +
  // guia obrigatória — nunca oferta de horários antes da validação.
  if (declared === 'convenio' || (!declared && allowConvenio && !allowParticular)) {
    const { slots: probe } = await offerExamSlots(attend, match, 'convenio', data.professionalId ?? null, data.professionalName);
    data.modality = 'convenio';
    data.examGuideStatus = 'awaiting';
    const examLabel = `${match.name}${data.professionalName ? ` com ${data.professionalName}` : ''}`;
    const onlyNote = !declared ? 'Esse exame é atendido somente por convênio.\n\n' : '';
    return {
      response: onlyNote + GUIDE_REQUEST_REPLY(data.convenioName ?? null, examLabel, GUIDE_AVAILABILITY_NOTE(examLabel, probe)),
      newState: { ...state, data, step: 3 },
    };
  }

  // Particular: agenda filtrada por profissionais que aceitam
  // particular — nunca oferta horário de quem não pode atender.
  const { slots } = await offerExamSlots(attend, match, 'particular', data.professionalId ?? null, data.professionalName);
  if (!slots.length) {
    return {
      response: `${match.name}: ${EXAM_UNAVAILABLE}`,
      newState: { activeFlow: null, data: {} },
    };
  }
  const onlyNote = !declared && !allowConvenio ? 'Esse exame é atendido somente como particular.\n\n' : '';
  const options = slots.slice(0, 5).map((s, i) =>
    `${i + 1}️⃣ ${formatSlotWhen(s.startsAt)}${s.professionalName ? ` — ${s.professionalName}` : ''}`);
  data.modality = 'particular';
  data.slotOptions = slots.slice(0, 5).map(s => ({
    id: s.id,
    startsAt: s.startsAt,
    professionalName: s.professionalName,
    professionalId: s.professionalId ?? null,
  }));
  data.slotOptionsAt = Date.now();
  return {
    response: `${onlyNote}Encontrei horários para ${match.name}:\n\n${options.join('\n')}\n\nResponda com o número do horário desejado ou informe outro exame.`,
    newState: { ...state, data, step: 2 },
  };
}

async function handleConsultationsStart(_context: string[], _query?: ClinicQueryFn): Promise<string> {
  // Passo 2.1 - Modalidade
  return `Você selecionou Consulta. Como será o seu atendimento?\n\n1️⃣ Convênio (Plano de Saúde)\n2️⃣ Particular`;
}

function getMissingData(data: ConversationFlowState['data']): string[] {
  const missing: string[] = [];
  
  if (!data.fullName) missing.push('- Nome Completo');
  if (!data.cpf) missing.push('- CPF');
  
  if (data.modality === 'convenio') {
    if (!data.convenioName) missing.push('- Nome do Convênio');
  } else {
    if (!data.turnoPreference) missing.push('- Preferência de turno (manhã ou tarde)');
  }
  
  return missing;
}

async function handleProceduresStart(_context: string[], _query?: ClinicQueryFn): Promise<string> {
  // Passo 3.1 - Status do Pedido
  return `Você selecionou Procedimento. Você já passou em consulta com algum médico da nossa equipe ou já possui solicitação médica para o procedimento?\n\n1️⃣ Sim, já tenho solicitação médica / indicação\n2️⃣ Não, preciso passar em avaliação primeiro`;
}

async function handleProceduresContinuation(context: string[], state: ConversationFlowState, _query?: ClinicQueryFn): Promise<FlowReply> {
  const lastMessage = context[context.length - 1] || '';
  const normalized = lastMessage.toLowerCase().trim();
  const updatedData = { ...state.data };
  let response = '';
  let newState: ConversationFlowState;
  
  const step = state.step || 1;
  
  switch (step) {
    case 1: // Passo 3.1 - Status do Pedido
      if (normalized === '1' || normalized.includes('sim') || normalized.includes('tenho') || normalized.includes('indicação')) {
        updatedData.hasMedicalRequest = true;
        newState = { ...state, data: updatedData, step: 2, lastQuestion: 'medical_request_details' };
        response = 'Perfeito! Informe se será por Convênio ou Particular, digite seu Nome Completo e envie uma foto ou PDF do pedido/laudo médico para que nossa equipe verifique a cobertura e o agendamento.';
      } else if (normalized === '2' || normalized.includes('não') || normalized.includes('preciso') || normalized.includes('avaliação')) {
        updatedData.hasMedicalRequest = false;
        newState = { ...state, data: updatedData, step: 2, lastQuestion: 'redirect_to_consultation' };
        response = 'Para realizar um procedimento com segurança, é necessária uma consulta prévia de avaliação. Digite 1 se deseja ir para o agendamento de Consulta agora.';
      } else {
        newState = state;
        response = 'Por favor, selecione uma opção:\n\n1️⃣ Sim, já tenho solicitação médica / indicação\n2️⃣ Não, preciso passar em avaliação primeiro';
      }
      break;
      
    case 2: // Passo 3.2 - Bifurcação
      if (updatedData.hasMedicalRequest === false) {
        // Redirecionar para consultas
        if (normalized === '1' || normalized.includes('sim') || normalized.includes('consulta')) {
          newState = { activeFlow: 'consultations', data: {}, step: 1, lastQuestion: 'modality' };
          response = 'Iniciando agendamento de Consulta.\n\nComo será o seu atendimento?\n\n1️⃣ Convênio (Plano de Saúde)\n2️⃣ Particular';
        } else {
          newState = state;
          response = 'Digite 1 se deseja ir para o agendamento de Consulta agora.';
        }
      } else {
        // Coletar dados para quem tem solicitação médica
        if (!updatedData.fullName && lastMessage.length > 3) {
          updatedData.fullName = lastMessage.trim();
        }
        
        if (!updatedData.modality) {
          if (normalized.includes('convênio') || normalized.includes('plano')) {
            updatedData.modality = 'convenio';
          } else if (normalized.includes('particular')) {
            updatedData.modality = 'particular';
          }
        }
        
        const missingData = getMissingData(updatedData);
        
        if (missingData.length > 0) {
          newState = { ...state, data: updatedData, step: 2 };
          response = missingData.join('\n') + '\n\nNão esqueça de enviar uma foto ou PDF do pedido/laudo médico.';
        } else {
          response = 'Recebemos seus dados. Por favor, envie uma foto ou PDF do pedido/laudo médico para que nossa equipe verifique a cobertura e o agendamento.\n\nApós o envio, nossa equipe analisará e entrará em contato para confirmar o agendamento.';
          newState = { ...state, data: updatedData, activeFlow: null };
        }
      }
      break;
      
    default:
      newState = state;
      response = 'Ops, algo deu errado. Por favor, entre em contato com a recepção.';
  }
  
  return { response, newState };
}

async function handleOtherStart(_context: string[], _query?: ClinicQueryFn): Promise<string> {
  let response = 'Para informações sobre financeiro, localização, horários de funcionamento ou para falar com um atendente:';
  
  if (storeConfigured()) {
    try {
      const sources = await retrieveKnowledge('financeiro localização horário funcionamento atendente');
      if (sources.length > 0) {
        response += ' Consulte as fontes aprovadas da clínica para informações atualizadas.';
      }
    } catch (error) {
      // Silenciar erro de RAG
    }
  }
  
  response += '\n\n📞 Por favor, entre em contato com a recepção para obter informações específicas.';
  response += '\n\nDeseja falar com um atendente agora?';
  return response;
}

async function handleOtherContinuation(context: string[], state: ConversationFlowState, _query?: ClinicQueryFn): Promise<FlowReply> {
  return { 
    response: 'Por favor, entre em contato com a recepção para obter as informações que você precisa. Deseja que eu transfira você para um atendente?',
    newState: { ...state, activeFlow: null }
  };
}

