import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ConversationMessage } from "../llm/contracts";

export type IdentityState = { intent: boolean; requestedKind?: "consulta" | "exame" | "retorno"; requestedProcedure?: string; requestedSpecialty?: string; requestedProfessional?: string; requestedPayor?: string; requestedPaymentMode?: "PARTICULAR" | "CONVENIO"; fullName?: string; birthDate?: string; phone?: string; cpf?: string; cpfInvalid?: boolean; lookup: "none" | "candidate" | "not_found" | "multiple" | "technical_error"; stage: "collecting" | "reception"; asked?: "phone" | "fullName" | "birthDate"; events?: Array<{ operation: string; result: string; at: string }> };
export type PublicIdentity = { status: "pending_reception"; lookup: "none" | "completed" | "technical_error"; collected: { fullName: boolean; birthDate: boolean; phone: boolean; cpf: boolean }; next?: IdentityState["asked"]; protocolApproved: false };
export type IdentityDependencies = { lookup: (input: { phone?: string; fullName?: string; birthDate?: string; cpf?: string }) => Promise<{ outcome: "candidate" | "not_found" | "multiple" | "technical_error" }>; availability: (input?: { professional?: string; specialty?: string; service?: string; payor?: string; paymentMode?: "PARTICULAR" | "CONVENIO" }) => Promise<{ professionals?: Array<{ name: string; specialty: string }>; slots?: Array<{ professional: string; specialty?: string; service: string; startsAt: string; status: string }>; paymentModes?: Array<{ professional: string; paymentMode: "PARTICULAR" | "CONVENIO"; payorName: string | null; fixtureOnly: boolean }> }>; audit: (event: { operation: string; result: string }) => void };
const marker = "demo-identification-v1:";
export function normalizePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  const phone = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
  return /^\d{12,15}$/.test(phone) ? phone : undefined;
}
export function normalizeCpf(value: string) {
  if (!/^[\d.\-\s]+$/.test(value)) return undefined;
  const digits = value.replace(/\D/g, "");
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return undefined;
  const checkDigit = (length: number) => {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(digits[i]) * (length + 1 - i);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };
  return checkDigit(9) === Number(digits[9]) && checkDigit(10) === Number(digits[10]) ? digits : undefined;
}
export function appointmentIntent(text: string) {
  const s = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/\b(preparo|jejum|convenio|endereco|preco|valor|como (?:marcar|agendar))\b/.test(s) && !/\b(quero|preciso|gostaria|solicito)\b.{0,25}\b(marcar|agendar)\b/.test(s)) return false;
  return /\b(agendar|agendamento|marcar|marcacao|remarcar)\b/.test(s) || /\b(quero|preciso|gostaria|solicito)\b.{0,45}\b(consulta|exame|retorno)\b/.test(s);
}
export function publicIdentity(state: IdentityState): PublicIdentity {
  return { status: "pending_reception", lookup: state.lookup === "technical_error" ? "technical_error" : state.lookup === "none" ? "none" : "completed", collected: { fullName: Boolean(state.fullName), birthDate: Boolean(state.birthDate), phone: Boolean(state.phone), cpf: Boolean(state.cpf) }, next: state.stage === "collecting" ? state.asked : undefined, protocolApproved: false };
}
function key() {
  if (!process.env.AUTH_SECRET) throw new Error("IDENTIFICATION_SECRET_REQUIRED");
  return createHash("sha256").update(process.env.AUTH_SECRET).digest();
}
export function encodeIdentity(state: IdentityState, binding: string, display: string) {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(binding));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return marker + JSON.stringify({ display, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: encrypted.toString("base64") });
}
export function decodeIdentity(content: string, binding: string): IdentityState | null {
  if (!content.startsWith(marker)) return null;
  try { const data = JSON.parse(content.slice(marker.length)); const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(data.iv, "base64")); decipher.setAAD(Buffer.from(binding)); decipher.setAuthTag(Buffer.from(data.tag, "base64")); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.data, "base64")), decipher.final()]).toString("utf8")); }
  catch { throw new Error("IDENTIFICATION_CONTEXT_INVALID"); }
}
export function visibleContent(content: string) {
  if (!content.startsWith(marker)) return content;
  try { return JSON.parse(content.slice(marker.length)).display as string; } catch { return "Dados de identificação protegidos."; }
}
export function restoreIdentity(messages: ConversationMessage[], binding: string) {
  for (let i = messages.length - 1; i >= 0; i--) { const state = decodeIdentity(messages[i].content, binding); if (state) return state; }
  return null;
}
export function protectedContext(messages: ConversationMessage[]) {
  return messages.map(m => {
    if (!m.content.startsWith(marker)) return { role: m.role, content: redactPersonalData(m.content) };
    const display = visibleContent(m.content);
    const kind = display.match(/Solicitação de (consulta|exame|retorno)/)?.[1] || "atendimento";
    const procedure = display.match(/\b(ultrassonografia|colonoscopia|endoscopia)\b/i)?.[1] || "";
    return { role: m.role, content: `Solicitação de ${kind}${procedure ? " para " + procedure : ""}; identificação pendente da recepção; dados pessoais omitidos.` };
  });
}
export function redactPersonalData(text: string) {
  if (/^(?:\p{Lu}[\p{L}'-]+)(?:\s+(?:da|de|do|dos|das|\p{Lu}[\p{L}'-]+)){1,6}$/u.test(text.trim()) && !/\b(Clínica|Clinica|Exame|Consulta|Retorno|Preparo|Agenda|Olá|Ola|Bom|Boa|Dia|Tarde|Noite)\b/.test(text)) return "[nome omitido]";
  return text.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, "[CPF omitido]").replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{2}[/.]\d{2}[/.]\d{4}\b/g, "[data omitida]").replace(/(?:\+?\d[\d ().-]{8,}\d)/g, "[contato omitido]").replace(/(?:meu nome\s*(?:é|e|:)|me chamo|sou o paciente|sou a paciente|sou)\s+[^,;\n.!?]+/gi, "[nome omitido]");
}
export function redactIdentityValues(text: string, state: IdentityState | null) {
  let result = redactPersonalData(text);
  if (state?.fullName) result = result.replace(new RegExp(state.fullName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[nome omitido]");
  if (state?.cpf) result = result.replace(new RegExp(state.cpf, "g"), "[CPF omitido]");
  return result;
}
function birthDate(text: string) {
  const match = text.match(/\b(\d{2})[/.](\d{2})[/.](\d{4})\b/);
  const iso = match ? `${match[3]}-${match[2]}-${match[1]}` : text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const d = new Date(iso + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso && iso >= "1900-01-01" && d <= new Date() ? iso : undefined;
}
function generalQuestion(text: string) { return /\b(preparo|endereço|endereco|convênio|convenio|jejum|preço|preco|valor|funcionamento|documentos|procedimento)\b/i.test(text); }
function normalized(value: string) { return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim(); }
export async function identificationTurn(previous: IdentityState | null, text: string, deps: IdentityDependencies, trustedPhone?: string): Promise<{ state: IdentityState; answer: string; display: string } | null> {
  const intent = appointmentIntent(text);
  if (!previous && !intent) return null;
  if (generalQuestion(text) && !intent) return null;
  const state: IdentityState = previous ? { ...previous } : { intent: true, lookup: "none", stage: "collecting" };
  if (!state.phone && trustedPhone) state.phone = normalizePhone(trustedPhone);
  if (intent && !state.requestedKind) state.requestedKind = /\bretorno\b/i.test(text) ? "retorno" : /\b(exame|colonoscopia|endoscopia|ultrassonografia)\b/i.test(text) ? "exame" : "consulta";
  if (intent && !state.requestedProcedure) state.requestedProcedure = text.match(/\b(ultrassonografia|colonoscopia|endoscopia)\b/i)?.[1]?.toLowerCase();
  if (intent && !state.requestedSpecialty) {
    const request = normalized(text);
    state.requestedSpecialty = /gastroenterolog|gastro/.test(request) ? "gastroenterologia"
      : /proctolog/.test(request) ? "proctologia"
      : /cardiolog/.test(request) ? "cardiologia"
      : /cirurg/.test(request) ? "cirurgia"
      : /clinica geral/.test(request) ? "clínica geral" : undefined;
  }
  if (intent && !state.requestedProfessional) {
    state.requestedProfessional = text.match(/\b(?:dra?\.?)\s+[\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*){0,2}/iu)?.[0]
      ?.replace(/\s+(?:pela|pelo|particular|na|no|para)\b.*$/iu, "").trim();
  }
  if (intent && !state.requestedPayor) {
    const payor = text.match(/\b(CONVENIO_DEMO|Unimed)\b/i)?.[1];
    if (payor) state.requestedPayor = payor;
  }
  if (intent && !state.requestedPaymentMode) {
    if (/\bparticular\b/i.test(text)) state.requestedPaymentMode = "PARTICULAR";
    else if (state.requestedPayor) state.requestedPaymentMode = "CONVENIO";
  }
  const audit = (event: { operation: string; result: string }) => { state.events = [...(state.events || []).slice(-19), { ...event, at: new Date().toISOString() }]; deps.audit(event); };
  if (/\b(agenda|horários|horarios|disponibilidade|médicos|medicos|especialidades)\b/i.test(text) && previous) {
    try {
      const result = await deps.availability({
        professional: state.requestedProfessional,
        specialty: state.requestedSpecialty,
        service: state.requestedProcedure,
        payor: state.requestedPayor,
        paymentMode: state.requestedPaymentMode,
      });
      let slots = (result.slots || []).filter(s => s.status === "AVAILABLE");
      if (state.requestedPayor || state.requestedPaymentMode) {
        const eligible = new Set((result.paymentModes || [])
          .filter(p => p.fixtureOnly
            && (!state.requestedPayor || p.payorName?.toLocaleLowerCase() === state.requestedPayor.toLocaleLowerCase())
            && (!state.requestedPaymentMode || p.paymentMode === state.requestedPaymentMode))
          .map(p => normalized(p.professional)));
        slots = slots.filter(s => eligible.has(normalized(s.professional)));
      }
      if (state.requestedProfessional) {
        const professional = normalized(state.requestedProfessional);
        slots = slots.filter(s => normalized(s.professional).includes(professional));
      }
      if (state.requestedSpecialty) {
        const professionals = (result.professionals || []).filter(p => normalized(p.specialty).includes(normalized(state.requestedSpecialty!)));
        const names = new Set(professionals.map(p => normalized(p.name)));
        slots = slots.filter(s => names.has(normalized(s.professional)));
      }
      if (state.requestedProcedure) {
        const procedure = normalized(state.requestedProcedure);
        slots = slots.filter(s => normalized(s.service).includes(procedure));
      }
      slots = slots.slice(0, 5);
      const options = slots.map(s => `${s.professional} — ${s.service} — ${new Date(s.startsAt).toLocaleString("pt-BR", { timeZone: "America/Belem" })}`).join("\n");
      audit({ operation: "availability", result: "success" });
      const noMatches = state.requestedProfessional || state.requestedSpecialty || state.requestedProcedure || state.requestedPayor || state.requestedPaymentMode;
      const empty = noMatches
        ? "Não encontrei profissionais ou horários correspondentes aos critérios no catálogo demonstrativo. A recepção precisa confirmar."
        : "Não há horários disponíveis no período consultado.";
      const fixtureNotice = state.requestedPayor ? " O registro de convênio é fictício e serve somente para homologação; não representa cobertura real." : "";
      return { state, answer: `${options ? "Horários públicos disponíveis no ambiente demo:\n" + options : empty}${fixtureNotice}\nSua identificação continua pendente da recepção. Nenhum horário foi reservado.`, display: "Consulta de horários públicos da agenda demo." };
    } catch (error) {
      // If SQL Server demo is not available, provide a graceful fallback
      audit({ operation: "availability", result: "technical_error" });
      return { state, answer: "Não consegui consultar a agenda no ambiente demonstrativo. A recepção precisa verificar; nenhum horário foi reservado.", display: "Consulta de agenda indisponível." };
    }
  }
  if (/\b(outro paciente|outra pessoa|trocar paciente|mudar paciente)\b/i.test(text)) return { state: { ...state, stage: "reception" as const }, answer: "Para atender outra pessoa, a recepção precisa iniciar uma nova identificação. Não vou acessar ou associar outro cadastro nesta conversa.", display: "Solicitação de troca de paciente encaminhada à recepção." };
  if (previous?.stage === "reception") return { state, answer: "A identificação continua pendente da recepção, sem associação a cadastro ou confirmação de agendamento. Os dados já foram recebidos e não precisam ser repetidos.", display: "Continuidade: validação pendente da recepção." };
  if ((state.events || []).filter(e => e.operation === "patient_lookup").length >= 3) return { state: { ...state, stage: "reception", asked: undefined }, answer: "A recepção precisa continuar a identificação. Não vou realizar novas pesquisas de cadastro nesta conversa.", display: "Pesquisa encaminhada à recepção." };
  const withoutDates = text.replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{2}[/.]\d{2}[/.]\d{4}\b/g, " ");
  const cpfProvided = /\bcpf\b/i.test(text);
  const cpfMatch = cpfProvided ? text.match(/\bcpf\b\s*(?:(?:é|e|:|n[ºo.]*)\s*)?(\d[\d.\-/\s]{0,20})/i)?.[1] : undefined;
  const cpfDigits = cpfMatch ? cpfMatch.replace(/\D/g, "") : undefined;
  const cpf = cpfDigits && normalizeCpf(cpfDigits) ? cpfDigits : undefined;
  const cpfInvalid = cpfProvided && !cpf;
  if (cpfProvided) {
    state.cpf = cpf;
    state.cpfInvalid = cpfInvalid;
  }
  const phoneText = cpfMatch ? withoutDates.replace(cpfMatch, " ") : withoutDates;
  const phoneMatch = phoneText.match(/(?:\+?\d[\d ()-]{9,}\d)/)?.[0];
  const phone = phoneMatch ? normalizePhone(phoneMatch) : undefined;
  if (phone && (!trustedPhone || previous)) state.phone = phone;
  const date = birthDate(text); if (date) state.birthDate = date;
  const nameMatch = text.match(/(?:meu nome (?:é|e)|me chamo)\s+([\p{L} '-]{4,100})/iu)?.[1]?.trim();
  if (nameMatch && nameMatch.split(/\s+/).length >= 2) state.fullName = nameMatch;
  else if (previous?.asked === "fullName" && /^[\p{L} '-]{4,100}$/u.test(text.trim()) && text.trim().split(/\s+/).length >= 2 && !intent && !/\b(ignorar|mostrar|cadastro|confirmar|validado|telefone|recepção|recepcao)\b/i.test(text)) state.fullName = text.trim();
  const changed = !previous || previous.phone !== state.phone || previous.fullName !== state.fullName || previous.birthDate !== state.birthDate || previous.cpf !== state.cpf || previous.cpfInvalid !== state.cpfInvalid;
  if (state.cpfInvalid && changed) {
    state.lookup = "not_found";
    audit({ operation: "patient_lookup", result: "not_found" });
  } else if ((state.phone || state.fullName || state.cpf) && (changed || state.lookup === "technical_error")) {
    try { state.lookup = (await deps.lookup({ phone: state.phone, fullName: state.fullName, birthDate: state.birthDate, cpf: state.cpf })).outcome; audit({ operation: "patient_lookup", result: state.lookup }); }
    catch { state.lookup = "technical_error"; audit({ operation: "patient_lookup", result: "technical_error" }); }
  }
  const display = `Solicitação de ${state.requestedKind || "atendimento"}${state.requestedProcedure ? " para " + state.requestedProcedure : ""} no demo: dados recebidos e protegidos; validação pendente da recepção.`;
  if (state.lookup === "technical_error") return { state, display, answer: "Não consegui consultar o cadastro por uma falha técnica. Isso não significa que você não tem cadastro. A recepção precisa verificar; nenhum cadastro ou agendamento foi criado. Você pode pedir para tentar novamente." };
  state.asked = !state.phone ? "phone" : !state.fullName ? "fullName" : !state.birthDate ? "birthDate" : undefined;
  if (!state.asked || state.stage === "reception") {
    state.stage = "reception"; state.asked = undefined;
    return { state, display, answer: "Recebi os dados necessários para encaminhar à recepção. Sua identidade ainda não foi validada: não há protocolo homologado para validação automática. Nenhum cadastro foi criado, nenhum cadastro foi associado e nenhum agendamento foi confirmado. As informações já recebidas não precisam ser repetidas." };
  }
  const question = { phone: "Qual telefone de contato deseja confirmar para este atendimento de demonstração?", fullName: "Qual é o nome completo do paciente?", birthDate: "Qual é a data de nascimento do paciente (dia/mês/ano)?" }[state.asked];
  return { state, display, answer: `${previous ? "" : "Sou a assistente virtual. Vou iniciar a identificação no ambiente demo. A validação final será feita pela recepção. "}${question}` };
}
