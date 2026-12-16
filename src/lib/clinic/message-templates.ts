// Modelos de mensagem por etapa do atendimento (WA-AKG).
// Cada etapa tem texto próprio — nunca reutilizar o modelo de outra.

export const CLINIC_NAME = "Procto Gastro";
export const CLINIC_ADDRESS = "Av. Generalíssimo Deodoro, 817 – Nazaré";
export const CLINIC_ARRIVAL_MINUTES = 15;
export const CLINIC_TIMEZONE = "America/Belem";

export type AttendanceKind = "consulta" | "exame";

function firstName(fullName: string | null | undefined): string {
  return (fullName ?? "").trim().split(/\s+/)[0] ?? "";
}

function validDate(iso: string): Date | null {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDateBR(iso: string): string {
  const d = validDate(iso);
  if (!d) return iso;
  return d.toLocaleDateString("pt-BR", { timeZone: CLINIC_TIMEZONE, day: "2-digit", month: "2-digit", year: "numeric" });
}

export function fmtTimeBR(iso: string): string {
  const d = validDate(iso);
  if (!d) return "";
  return d.toLocaleTimeString("pt-BR", { timeZone: CLINIC_TIMEZONE, hour: "2-digit", minute: "2-digit" });
}

function modalityLabel(modality: string, convenioName?: string | null): string {
  if (modality === "CONVENIO") return `Convênio${convenioName ? ` (${convenioName})` : ""}`;
  return "Particular";
}

function kindLabels(kind: AttendanceKind): { service: string; attendance: string } {
  return kind === "exame"
    ? { service: "Exame", attendance: "Exame" }
    : { service: "Especialidade", attendance: "Consulta" };
}

export type PendingRequestInput = {
  patientName: string;
  kind: AttendanceKind;
  serviceLabel: string;
  professionalName?: string | null;
  startsAt: string;
  modality: string;
  convenioName?: string | null;
  attendanceType?: string | null;
  protocol: string;
  conflict?: boolean;
};

// A. Solicitação recebida — ainda pendente de confirmação pela recepção.
export function pendingRequestText(input: PendingRequestInput): string {
  const name = firstName(input.patientName) || input.patientName || "paciente";
  const labels = kindLabels(input.kind);
  const type = input.kind === "exame"
    ? labels.attendance
    : `Consulta${input.attendanceType ? ` — ${input.attendanceType}` : ""}`;
  return (
    `Olá, ${name}! 😊\n\n` +
    `Recebemos sua solicitação de atendimento na ${CLINIC_NAME}.\n\n` +
    `Confira os dados:\n\n` +
    `📋 ${labels.service}: ${input.serviceLabel}\n` +
    `👨‍⚕️ Profissional: ${input.professionalName ?? "a definir"}\n` +
    `📅 Data solicitada: ${fmtDateBR(input.startsAt)}\n` +
    `🕒 Horário solicitado: ${fmtTimeBR(input.startsAt)}\n` +
    `💳 Modalidade: ${modalityLabel(input.modality, input.convenioName)}\n` +
    `📌 Tipo de atendimento: ${type}\n\n` +
    `🔎 Protocolo: ${input.protocol}\n\n` +
    `Sua solicitação está em análise pela nossa recepção.\n\n` +
    `Atenção: este horário ainda não está confirmado. Assim que a recepção concluir o agendamento, enviaremos uma nova mensagem com a confirmação.` +
    (input.conflict
      ? `\n\nIdentificamos uma possível sobreposição de horário; a recepção irá verificar.`
      : "") +
    `\n\nObrigado por escolher a ${CLINIC_NAME}!`
  );
}

export type ConfirmedAppointmentInput = {
  patientName: string;
  kind: AttendanceKind;
  serviceLabel: string;
  professionalName?: string | null;
  startsAt: string;
  modality: string;
  convenioName?: string | null;
  attendanceType?: string | null;
  protocol: string;
  prepText?: string | null;
};

// B. Agendamento confirmado pela recepção/XClinic.
export function confirmedAppointmentText(input: ConfirmedAppointmentInput): string {
  const name = firstName(input.patientName) || input.patientName || "paciente";
  const labels = kindLabels(input.kind);
  const type = input.kind === "exame"
    ? labels.attendance
    : `Consulta${input.attendanceType ? ` — ${input.attendanceType}` : ""}`;
  return (
    `Olá, ${name}! 😊\n\n` +
    `Temos uma ótima notícia: seu atendimento na ${CLINIC_NAME} está confirmado!\n\n` +
    `📋 DADOS DO AGENDAMENTO\n\n` +
    `👨‍⚕️ Profissional: ${input.professionalName ?? "a definir"}\n` +
    `🩺 ${labels.service}: ${input.serviceLabel}\n` +
    `📌 Atendimento: ${type}\n` +
    `📅 Data: ${fmtDateBR(input.startsAt)}\n` +
    `🕒 Horário: ${fmtTimeBR(input.startsAt)}\n` +
    `💳 Modalidade: ${modalityLabel(input.modality, input.convenioName)}\n\n` +
    `📍 Local de atendimento:\n${CLINIC_ADDRESS}\n\n` +
    `⏰ Orientações para o dia:\n` +
    `• Chegue com ${CLINIC_ARRIVAL_MINUTES} minutos de antecedência.\n` +
    `• Traga documento oficial com foto.\n` +
    `• Traga exames anteriores relacionados ao atendimento, se houver.\n\n` +
    (input.kind === "exame" && input.prepText
      ? `📋 Orientações de preparo:\n${input.prepText}\n\n`
      : "") +
    `🔎 Protocolo: ${input.protocol}\n\n` +
    `Em caso de dúvidas ou necessidade de alteração, entre em contato com nossa recepção.\n\n` +
    `Será um prazer receber você!`
  );
}

export type ReminderInput = {
  patientName: string;
  kind: AttendanceKind;
  serviceLabel: string;
  professionalName?: string | null;
  startsAt: string;
};

// C. Lembrete antes do atendimento (campanhas).
export function reminderText(input: ReminderInput): string {
  const name = firstName(input.patientName);
  const labels = kindLabels(input.kind);
  return (
    `Olá${name ? `, ${name}` : ""}! Tudo bem? 😊\n\n` +
    `Este é um lembrete do seu atendimento na ${CLINIC_NAME}.\n\n` +
    `📅 Data: ${fmtDateBR(input.startsAt)}\n` +
    `🕒 Horário: ${fmtTimeBR(input.startsAt)}\n` +
    `👨‍⚕️ Profissional: ${input.professionalName ?? "a definir"}\n` +
    `🩺 ${labels.service}: ${input.serviceLabel}\n\n` +
    `📍 Local: ${CLINIC_ADDRESS}\n\n` +
    `Não se esqueça de levar seu documento com foto e exames anteriores, se tiver.\n\n` +
    `Pedimos que chegue com ${CLINIC_ARRIVAL_MINUTES} minutos de antecedência.\n\n` +
    `Para confirmar sua presença, responda *CONFIRMAR*.\n` +
    `Se não puder comparecer, responda *NÃO CONFIRMAR* e nossa recepção entrará em contato.\n\n` +
    `Estamos aguardando você!`
  );
}

export type CancellationInput = {
  patientName: string;
  kind: AttendanceKind;
  serviceLabel: string;
  professionalName?: string | null;
  startsAt: string;
};

// D. Cancelamento/desistência do atendimento.
export function cancellationText(input: CancellationInput): string {
  const name = firstName(input.patientName);
  const labels = kindLabels(input.kind);
  const when = input.startsAt ? ` de ${fmtDateBR(input.startsAt)} às ${fmtTimeBR(input.startsAt)}` : "";
  return (
    `Olá${name ? `, ${name}` : ""}! 😊\n\n` +
    `Registramos o cancelamento do seu atendimento na ${CLINIC_NAME}${when}.\n\n` +
    `👨‍⚕️ Profissional: ${input.professionalName ?? "a definir"}\n` +
    `🩺 ${labels.service}: ${input.serviceLabel}\n\n` +
    `A recepção foi avisada e poderá liberar o horário para outros pacientes.\n\n` +
    `Se quiser remarcar, é só responder por aqui ou procurar nossa recepção. Teremos prazer em ajudar.\n\n` +
    `Obrigado por escolher a ${CLINIC_NAME}!`
  );
}

// Apresentação institucional exibida UMA vez por conversa após uma
// resposta de preço — texto fixo de marketing, nunca dados de fonte.
// O marcador no título permite detectar repetições no histórico.
export const INSTITUTIONAL_PRESENTATION_TAG = "CONHEÇA A PROCTO GASTRO";
export const INSTITUTIONAL_PRESENTATION =
  `🏥 ${INSTITUTIONAL_PRESENTATION_TAG}\n\n` +
  `A Procto Gastro é uma clínica especializada em saúde gastrointestinal e proctológica, formada por profissionais experientes e comprometidos com o cuidado e o bem-estar dos pacientes.\n\n` +
  `🩺 SEGURANÇA E TECNOLOGIA\n` +
  `• Exames de endoscopia e colonoscopia realizados com sedação por médicos anestesiologistas, proporcionando maior segurança.\n` +
  `• Equipamentos de última geração.\n` +
  `• Equipe especializada e experiente.\n\n` +
  `💙 CONFORTO E ACESSIBILIDADE\n` +
  `• Estrutura ampla e confortável.\n` +
  `• Boa acessibilidade.\n` +
  `• Estacionamento próprio.\n` +
  `• Localização de fácil acesso no bairro de Nazaré.\n\n` +
  `Nosso compromisso é oferecer atendimento especializado e ajudar você a cuidar da sua saúde com segurança e atenção.\n` +
  `🌐 Conheça mais sobre a Procto Gastro em nosso site e em nossas redes sociais.\n\n` +
  `Você gostaria de prosseguir com o agendamento ou precisa de mais informações?`;
