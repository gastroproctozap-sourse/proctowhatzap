// ============================================================
// intent-engine.ts — interpretação semântica e contextual.
//
// Analisa a mensagem do paciente e produz uma estrutura rica de
// intenção: serviço, especialidade, profissional, modalidade,
// datas relativas resolvidas no fuso da clínica, preferências de
// horário, paciente referido, tópico informativo e ambiguidades.
//
// Determinístico e sem dependências externas — mesmo estilo dos
// demais classificadores do projeto (conversation-style,
// menu-router). Nunca inventa dados: só extrai o que está
// explícito na mensagem. Ambiguidades são reportadas para o
// chamador esclarecer — nunca resolvidas por inferência.
// ============================================================

export type ScheduleService = "consultation" | "exam" | "procedure";
export type IntentKind =
  | "schedule"
  | "info"
  | "social"
  | "handoff"
  | "schedule_change"
  | "other";

export interface IntentAnalysis {
  kind: IntentKind;
  // Intenção de agenda (quando kind === "schedule" ou secundária)
  service: ScheduleService | null;
  specialty?: string;
  professionalQuery?: string;
  professionalAny?: boolean;
  modality?: "particular" | "convenio";
  convenioName?: string;
  consultationType?: "primeira" | "retorno";
  examType?: string;
  procedureType?: string;
  // Preferências de agenda — datas já resolvidas no fuso da clínica
  date?: string;            // YYYY-MM-DD
  weekday?: number;         // 0=domingo .. 6=sábado
  period?: "manha" | "tarde" | "noite";
  earliest?: boolean;
  nextWeek?: boolean;
  minHour?: number;         // "depois das 14h", "a partir das 10"
  // Paciente referido ("para minha mãe") — a coleta de dados segue o fluxo
  referredPatient?: "self" | "third_party";
  // Pergunta informativa — tópico normalizado para escopo do RAG
  infoTopic?: string;
  // Intenções secundárias detectadas na mesma mensagem
  secondaryIntents: IntentKind[];
  // Ambiguidades que exigem esclarecimento antes de agir
  ambiguities: string[];
  wantsHuman?: boolean;
}

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Fuso oficial da clínica (Belém). America/Belem e America/Sao_Paulo são
// ambos UTC-3 sem horário de verão atualmente — resultados idênticos hoje,
// mas Belem é imune a um eventual retorno do horário de verão em SP.
const tz = "America/Belem";

// ---------- Relógio da clínica ----------

function clinicToday(now: Date): { y: number; m: number; d: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "";
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { y: +get("year"), m: +get("month"), d: +get("day"), weekday: wdMap[get("weekday")] ?? -1 };
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

function addDays(base: { y: number; m: number; d: number }, days: number) {
  const dt = new Date(Date.UTC(base.y, base.m - 1, base.d + days));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

// ---------- Vocabulário ----------

const SERVICE_NOUNS: Array<[RegExp, ScheduleService]> = [
  [/\b(exames?|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|ph[\s-]?metria|ph[\s-]?impedancia|manometria|holter|mapa|check.?up|ressonancia|mamografia|densitometria)\b/i, "exam"],
  [/\b(procedimentos?|cirurgias?|cirurgico|cirúrgico|internacao|internação|biópsia|biopsia|polipectomia|escleroterapia)\b/i, "procedure"],
  [/\b(consultas?|retorno|retornos|reconsulta|acompanhamento|retornando|primeira consulta)\b/i, "consultation"],
];

const SPECIALTY_ALIASES: Array<[RegExp, string]> = [
  [/procto|coloprocto|proctologia/, "proctologia"],
  [/gastro/, "gastroenterologia"],
  [/cirurg/, "cirurgia"],
  [/onco|obesidade|bariatr/, "oncologia"],
  [/cardio/, "cardiologia"],
  [/dermat/, "dermatologia"],
  [/ortopedia|ortopedia/, "ortopedia"],
  [/pediatr/, "pediatria"],
  [/psiquiatr/, "psiquiatria"],
  [/oftalm/, "oftalmologia"],
  [/urolog/, "urologia"],
  [/nutri/, "nutricao"],
  [/clinica geral|clínica geral/, "clinica geral"],
];

const WEEKDAY_PATTERNS: Array<[RegExp, number]> = [
  [/segunda(?:-feira)?/, 1], [/ter[cç]a(?:-feira)?/, 2], [/quarta(?:-feira)?/, 3],
  [/quinta(?:-feira)?/, 4], [/sexta(?:-feira)?/, 5], [/s[aá]bado/, 6], [/domingo/, 0],
];

const ACTION_SCHEDULE = /\b(agendar|agendamento|marcar|marca[cç][aã]o|marcacao|remarcar|remarca[cç][aã]o|marquei|agendei)\b/i;
const INTENT_SCHEDULE = /\b(quero|gostaria|preciso|solicito|vou|podemos|pode|posso|poderia|tem como|da para|d[aá] para|como faco|como fa[cç]o|me ajuda|me ajude|verificar|verifica|fazer|realizar|consultar|tenho|tem|há|ha)\b/i;
const MAKE_SCHEDULE = /\b(fazer|realizar)\b/i;
const EXAM_TERMS = /\b(exames?|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|ph[\s-]?metria|ph[\s-]?impedancia|manometria|holter|mapa|check.?up|ressonancia|mamografia|densitometria)\b/i;
const PROC_TERMS = /\b(procedimentos?|cirurgias?|cirurgico|cirúrgico|internacao|internação|biópsia|biopsia|polipectomia|escleroterapia)\b/i;
const CONSULT_TERMS = /\b(consultas?|retorno|retornos|reconsulta|acompanhamento|retornando)\b/i;
const SPECIALIST_ANY = new RegExp(`(?:${SPECIALTY_ALIASES.map(a => a[0].source).join("|")})`, "i");
const DR_NAME = /\b(?:dr|dra|doutor|doutora)\.?\s+([a-zà-ú]{2,})/i;
// Termos de disponibilidade: "tem médico quinta?", "há horário amanhã?"
const AVAILABILITY_TERMS = /\b(medico|médico|profissional|horario|horário|vaga|vagas|disponibilidade|grade|atendimento)\b/i;

// Atributos/crendenciais do profissional — "tem mestrado", "é titular",
// "tem CRM". Quando o sujeito é o médico (dr./médico/especialista) e o
// predicado é credencial, a mensagem é dúvida informativa, não agenda.
const PROFESSIONAL_ATTRIBUTE =
  /\b(mestrado|mestra|mestre|doutorado|doutora|especializa[cç][aã]o|especialista|crm|rqe|t[ií]tulo|forma[cç][aã]o|formado|formada|graduad[oa]|p[oó]s-?gradua|atua|atua[cç][aã]o|experi[eê]ncia|biografia|curr[ií]culo|membro|titular|professor|livro|artigo|publica[cç][aã]o|publicado|publishes)\b/i;

// Verbos/substantivos de PEDIDO de agenda — "quero médico especialista",
// "preciso de consulta com doutor" são agendamento mesmo citando o
// profissional. A cópula informativa ("tem", "é", "atua") não entra aqui.
const SCHEDULE_REQUEST =
  /\b(quero|queria|gostaria|preciso|solicito|vou|podemos|pode|posso|poderia|fazer|realizar|agendar|marcar|remarcar|verificar|consulta|exame|retorno|horario|horário|vaga|disponibilidade|atendimento|preco|preço|valor|custa|custo)\b/i;

// Sujeito "profissional" genérico para perguntas de atributo — "o médico
// tem doutorado?", "a profissional é titular?". Não inclui termos de
// disponibilidade (horário, vaga) para não desviar perguntas de agenda.
const PROFESSIONAL_SUBJECT = /\b(dr|dra|doutor|doutora|m[eé]dic[oa]s?|profissional|especialista)\b/i;

const INFO_TOPIC_PATTERNS: Array<[RegExp, string]> = [
  [/preparo|jejum|jejum|como me preparar/, "preparo"],
  [/valor|preco|preço|custa|custam|quanto|qto|qt\b|preço|preco/, "preco"],
  [/convenio|convênio|plano de sa[uú]de|unimed|bradesco|amil|aceita|cobre|cobertura/, "convenio"],
  [/resultado|resultados|laudo|atestado/, "resultado"],
  [/endereco|endereço|localizacao|localização|onde fica/, "endereco"],
  [/telefone|contato|whatsapp/, "contato"],
  [/horario de funcionamento|funcionamento|abre|fecha/, "funcionamento"],
  [/especialidade|quais especialidades|medicos|médicos|profissionais/, "profissionais"],
];

const THIRD_PARTY = /\b(minha|meu|para (a|o|meu|minha)|pra (a|o|meu|minha))\s+(m[aã]e|pai|esposa|esposo|filh[oa]|av[oó]|ti[oa]|irm[aã]o|marido|esposo|companheira?|namorad[oa]|sogr[ao]|nora|genro|sobrinh[oa]|padrinho|madrinha|tutor|respons[aá]vel)\b/i;
const SELF_REF = /\b(eu|pra mim|para mim|comigo|eu mesmo|eu mesma|minha consulta|meu exame)\b/i;

const HANDOFF = /\b(atendente|atendimento humano|recep[cç][aã]o|recepcionista|operador|pessoa|humano|falar com alguem|falar com alguém)\b/i;
const SCHEDULE_CHANGE = /\b(mudar|trocar|alterar|remarcar|adiar|adiant\w*|antecip\w*|desmarcar|cancelar|outro hor[aá]rio|troca de hor[aá]rio)\b/i;

const INFO_QUESTION_LEAD = /^(como|qual|quais|quanto|qto|qt|onde|quando|por ?que|porque|quem|cujo|estou|tem|há|ha|voc[eê]s?|a cl[ií]nica|o dr|a dra|dr |dra |quero saber|gostaria de saber|queria saber|preciso saber|saber)\b/i;
const INFO_MARKER_ANY = new RegExp(`(?:${INFO_TOPIC_PATTERNS.map(p => p[0].source).join("|")})`, "i");

// Pedido explícito de informação sem tópico específico nem verbo de ação de
// agenda — "informações sobre o Dr. X", "gostaria de saber/conhecer",
// "me conta sobre". Sem ACTION_SCHEDULE, a mensagem atual é dúvida e
// classifica como info mesmo com substantivo de serviço/profissional na
// frase. Leads interrogativos genéricos ("tem", "como", "qual") NÃO entram
// aqui: "tem médico quinta?" é pergunta de agenda, não de conhecimento.
const INFO_REQUEST =
  /\b(informa[cç][a-zà-ú]*|gostaria de (saber|conhecer|informar)|queria (saber|conhecer|informar)|quero saber|quer saber|preciso saber|precisava saber|saber sobre|saber se|me (conta|fala|explica|diz|informa) sobre|posso saber|pode me (falar|contar|explicar)|falar sobre|fale sobre)\b/i;

function detectInfoTopic(n: string): string | undefined {
  for (const [re, topic] of INFO_TOPIC_PATTERNS) if (re.test(n)) return topic;
  return undefined;
}

function detectService(n: string, hasAction: boolean): ScheduleService | null {
  // Exame/procedimento explícito sempre vence; substantivo de consulta idem.
  for (const [re, svc] of SERVICE_NOUNS) if (re.test(n)) return svc;
  if (EXAM_TERMS.test(n)) return "exam";
  if (PROC_TERMS.test(n)) return "procedure";
  if (CONSULT_TERMS.test(n)) return "consultation";
  if (ACTION_SCHEDULE.test(n)) {
    // "agendar/marcar" + especialidade ou "dr." → consulta é o default
    // operacional (exames/procedimentos têm substantivo próprio).
    return "consultation";
  }
  if (INTENT_SCHEDULE.test(n)) {
    if (MAKE_SCHEDULE.test(n)) {
      // "quero fazer gastro" — sem substantivo de serviço: ambíguo.
      return null;
    }
    return SPECIALIST_ANY.test(n) || DR_NAME.test(n) ? "consultation" : null;
  }
  return null;
}

// ============================================================
// Análise principal
// ============================================================

export interface TemporalHints {
  date?: string;
  weekday?: number;
  period?: "manha" | "tarde" | "noite";
  earliest?: boolean;
  nextWeek?: boolean;
  minHour?: number;
}

// Extrai preferências temporais de qualquer mensagem — reutilizado pelo
// fluxo de consultas para mensagens intermediárias ("amanhã de manhã",
// "depois das 14h"). A informação mais recente prevalece no merge.
export function extractTemporal(message: string, now: Date = new Date()): TemporalHints {
  const n = norm(message.trim());
  const out: TemporalHints = {};
  if (!n) return out;
  const today = clinicToday(now);

  for (const [re, dow] of WEEKDAY_PATTERNS) {
    if (re.test(n)) {
      if (/proxima|próxima|que vem|semana que vem/.test(n)) {
        out.nextWeek = true;
        out.weekday = dow;
      } else {
        out.weekday = dow;
      }
      break;
    }
  }
  if (/\bsemana que vem\b/.test(n) && out.weekday === undefined) out.nextWeek = true;

  if (/\bdepois de amanha\b|\bdepois de amanh[aã]\b/.test(n)) {
    const d = addDays(today, 2);
    out.date = iso(d.y, d.m, d.d);
  } else if (/\bamanha\b|\bamanh[aã]\b/.test(n)) {
    const d = addDays(today, 1);
    out.date = iso(d.y, d.m, d.d);
  } else if (/\bhoje\b/.test(n)) {
    out.date = iso(today.y, today.m, today.d);
  } else {
    const dm = n.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    if (dm) {
      const y = dm[3] ? (dm[3].length === 2 ? 2000 + +dm[3] : +dm[3]) : today.y;
      out.date = `${y}-${pad(+dm[2])}-${pad(+dm[1])}`;
    }
  }

  if (/\bmanha|manhã|cedo\b/.test(n) && !/\btarde|noite/.test(n)) out.period = "manha";
  else if (/\btarde\b/.test(n) && !/\bmanha|noite/.test(n)) out.period = "tarde";
  else if (/\bnoite\b/.test(n)) out.period = "noite";

  if (/mais cedo|primeiro horario|primeiro horário|o quanto antes|mais proximo|mais próximo|disponivel mais cedo|quanto antes/.test(n)) {
    out.earliest = true;
  }

  const hourM = n.match(/(?:depois|a partir|apos|após|em diante|so |só )?\s*(?:das|de|as)?\s*(\d{1,2})\s*(?:h|:00|horas?)\b/);
  if (hourM && /depois|a partir|apos|após|em diante|so |só /.test(n)) {
    const h = +hourM[1];
    if (h >= 0 && h <= 23) out.minHour = h;
  }

  // Horário por extenso: "para as dez", "às 14h", "depois das duas".
  // "para/às X" = preferência a partir daquele horário (minHour).
  const HOUR_WORDS = /\b(?:uma|um|duas|dois|tres|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezassete|dezessete|dezoito|dezenove|dezanove|vinte)\b/;
  const HOUR_WORD_VALUE: Record<string, number> = {
    uma: 1, um: 1, duas: 2, dois: 2, tres: 3, "três": 3, quatro: 4, cinco: 5,
    seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12,
    treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16,
    dezassete: 17, dezessete: 17, dezoito: 18, dezenove: 19, dezanove: 19, vinte: 20,
  };
  if (out.minHour === undefined) {
    const wm = n.match(new RegExp(`(?:para|pra|as|às|depois das|a partir das|apos|após)\\s+(?:as\\s+|às\\s+|das\\s+)?(${HOUR_WORDS.source})(\\s*(?:h|horas?|em ponto)\\b)?`));
    if (wm) {
      const h = HOUR_WORD_VALUE[wm[1]];
      // Palavras <10 ("para uma consulta") só valem com marcador de hora —
      // evita confundir "uma" de quantidade com horário.
      if (h !== undefined && h <= 23 && (h >= 10 || wm[2])) out.minHour = h;
    }
  }
  // Dígito sem marcador de "depois": "para as 10", "às 14h", "quero 10 horas"
  if (out.minHour === undefined) {
    const dm = n.match(/(?:para|pra|as|às|quero|prefiro|pode ser|somente|só)\s+(?:as\s+|às\s+|das\s+)?(\d{1,2})\s*(?:h|horas?|em ponto)\b/);
    if (dm) {
      const h = +dm[1];
      if (h >= 0 && h <= 23) out.minHour = h;
    }
  }
  return out;
}

export function analyzePatientMessage(message: string, now: Date = new Date()): IntentAnalysis {
  const text = message.trim();
  const n = norm(text);
  const out: IntentAnalysis = { kind: "other", service: null, secondaryIntents: [], ambiguities: [] };
  if (!n || n.length > 1000) return out;

  const temporal = extractTemporal(text, now);
  Object.assign(out, temporal);

  // --- Handoff explícito ---
  if (HANDOFF.test(n) && /\b(querer|quer|gostaria|preciso|pode|poderia|tem como|chama|chamar|encaminha|encaminhar|transferir|falar)\b/.test(n)) {
    out.kind = "handoff";
    out.wantsHuman = true;
    return out;
  }

  // --- Alteração de agenda ---
  if (SCHEDULE_CHANGE.test(n)) {
    out.kind = "schedule_change";
    return out;
  }

  // --- Especialidade / profissional ---
  for (const [re, label] of SPECIALTY_ALIASES) {
    if (re.test(n)) { out.specialty = label; break; }
  }
  if (!out.professionalAny && /\bqualquer (medico|médico|profissional|doutor)|tanto faz|sem preferencia|sem preferência|primeiro horario disponivel|primeiro horário disponível/.test(n)) {
    out.professionalAny = true;
  }
  const dr = n.match(DR_NAME);
  if (dr && !out.professionalAny) {
    out.professionalQuery = dr[1];
  }

  // --- Modalidade / tipo de consulta ---
  if (/\bparticular|privado\b/.test(n)) out.modality = "particular";
  else if (/\bconvenio|convênio|plano de saude|plano saúde|unimed|bradesco|amil|sulamerica|hapvida|prevent senior|porto saude\b/.test(n)) {
    out.modality = "convenio";
    const plan = n.match(/unimed|bradesco|amil|sulamerica|hapvida|prevent senior|porto saude/);
    if (plan) out.convenioName = plan[0].replace(/\b\w/g, c => c.toUpperCase());
  }
  if (/\b(primeira consulta|primeira vez|nunca (fui|consultei|passei)|paciente novo|sou novo|sou nova)\b/.test(n)) {
    out.consultationType = "primeira";
  } else if (/\b(retorno|reconsulta|ja fui atendid|já fui atendid|sou paciente|ja me consultei|já me consultei|ja consultei|já consultei|acompanhamento|retornando)\b/.test(n)) {
    out.consultationType = "retorno";
  }

  // --- Paciente referido ---
  if (THIRD_PARTY.test(n) && !SELF_REF.test(n)) out.referredPatient = "third_party";
  else if (SELF_REF.test(n) || THIRD_PARTY.test(n)) out.referredPatient = "self";

  // --- Intenção informativa ---
  const infoTopic = detectInfoTopic(n);
  const infoQuestion = INFO_QUESTION_LEAD.test(text.trim()) || INFO_MARKER_ANY.test(n);
  const service = detectService(n, ACTION_SCHEDULE.test(n));

  // Pedido explícito de informação sem verbo de ação de agenda é dúvida —
  // classifica como info antes de schedule, que exigiria ACTION_SCHEDULE.
  // Composto com verbo de ação ("...e quero agendar") segue o caminho de
  // agenda; handoff e alteração de agenda já retornaram acima.
  if (!ACTION_SCHEDULE.test(n) && INFO_REQUEST.test(n)) {
    out.kind = "info";
    out.infoTopic = infoTopic;
    if (INTENT_SCHEDULE.test(n) && (service || out.specialty || SPECIALIST_ANY.test(n))) {
      out.secondaryIntents.push("schedule");
      if (service) out.service = service;
    }
    return out;
  }

  // Pergunta sobre ATRIBUTOS do profissional ("dr X tem mestrado?",
  // "a dra é titular?") é informativa: "tem"/"é" aqui são cópula, não
  // pedido de disponibilidade. Sem verbo de ação de agenda, sem
  // substantivo de serviço e sem lead de disponibilidade ("tem médico
  // amanhã?"), classifica como info para ir ao RAG.
  if (!ACTION_SCHEDULE.test(n)
    && !SCHEDULE_REQUEST.test(n)
    && (DR_NAME.test(n) || SPECIALIST_ANY.test(n) || PROFESSIONAL_SUBJECT.test(n))
    && PROFESSIONAL_ATTRIBUTE.test(n)
    && !/^\s*(tem|há|ha|existe|tem como|da para|dá para)\b/i.test(text.trim())
    && !SERVICE_NOUNS.some(([re]) => re.test(n))) {
    out.kind = "info";
    out.infoTopic = infoTopic;
    return out;
  }

  // --- Classificação principal ---
  const hasScheduleAction = ACTION_SCHEDULE.test(n) || (INTENT_SCHEDULE.test(n) && service !== null);

  if (hasScheduleAction && service) {
    out.kind = "schedule";
    out.service = service;
    if (EXAM_TERMS.test(n)) out.examType = n.match(EXAM_TERMS)?.[0];
    if (PROC_TERMS.test(n)) out.procedureType = n.match(PROC_TERMS)?.[0];
    if (infoTopic) out.secondaryIntents.push("info");
    // "quero fazer gastro" — fazer/realizar + só especialidade, sem
    // substantivo de serviço: consulta ou exame? Esclarecer, não chutar.
    if (!SERVICE_NOUNS.some(([re]) => re.test(n)) && !EXAM_TERMS.test(n) && !PROC_TERMS.test(n) && MAKE_SCHEDULE.test(n) && out.specialty) {
      out.ambiguities.push("service_unclear");
    }
    // "quero fazer gastro" também pode ser exame de gastro? coberto acima.
    return out;
  }

  if (hasScheduleAction && !service) {
    // Tem intenção de agenda mas não dá para saber o serviço.
    out.kind = "schedule";
    out.ambiguities.push("service_unclear");
    return out;
  }

  // Verbo de agenda + substantivo de fluxo sem verbo de ação ("gostaria de
  // marcar retorno") — detectService cobre via CONSULT_TERMS.
  if (INTENT_SCHEDULE.test(n) && (service || SPECIALIST_ANY.test(n) || DR_NAME.test(n) || AVAILABILITY_TERMS.test(n))) {
    if (MAKE_SCHEDULE.test(n) && out.specialty && !service) {
      out.kind = "other";
      out.ambiguities.push("service_unclear");
      return out;
    }
    if (service) {
      out.kind = "schedule";
      out.service = service;
      return out;
    }
    // Só especialidade/profissional/disponibilidade, sem substantivo de
    // serviço: "tem gastro amanhã?", "tem médico quinta de manhã?" —
    // pergunta de disponibilidade → agenda de consultas com data/período.
    if (SPECIALIST_ANY.test(n) || DR_NAME.test(n) || AVAILABILITY_TERMS.test(n)) {
      if (/^tem|^há|^ha|^existe|disponivel|disponível|tem horario|tem horário|vagas?/i.test(text.trim())) {
        out.kind = "schedule";
        out.service = "consultation";
        return out;
      }
      out.kind = "other";
      out.ambiguities.push("service_unclear");
      return out;
    }
  }

  // --- Informativo ---
  if (infoTopic || infoQuestion) {
    out.kind = "info";
    out.infoTopic = infoTopic;
    // Intenção de agenda embutida na mesma mensagem (composta)
    if ((ACTION_SCHEDULE.test(n) || INTENT_SCHEDULE.test(n)) && (service || SPECIALIST_ANY.test(n))) {
      out.secondaryIntents.push("schedule");
      if (service) out.service = service;
    }
    return out;
  }

  return out;
}

// ============================================================
// Utilitários de contexto
// ============================================================

// Mescla preferências: o valor mais recente e explícito prevalece.
// Usado para carregar dicas entre turnos ("só posso de manhã" → agenda).
export function mergePreferences(
  base: Partial<IntentAnalysis> | undefined,
  incoming: Partial<IntentAnalysis>,
): Partial<IntentAnalysis> {
  const out: Partial<IntentAnalysis> = { ...(base ?? {}) };
  for (const key of ["date", "weekday", "period", "minHour", "specialty", "professionalQuery", "convenioName", "consultationType", "examType", "modality"] as const) {
    const v = incoming[key];
    if (v !== undefined) (out as Record<string, unknown>)[key] = v;
  }
  if (incoming.professionalAny) out.professionalAny = true;
  if (incoming.earliest) out.earliest = true;
  if (incoming.nextWeek) out.nextWeek = true;
  if (incoming.referredPatient) out.referredPatient = incoming.referredPatient;
  return out;
}

// Converte a análise em seedData do fluxo de consultas (menu-router).
// Somente campos que o fluxo já entende — nada é inventado.
export function analysisToConsultationSeed(a: IntentAnalysis): Record<string, unknown> {
  const seed: Record<string, unknown> = {};
  const slotPreference: Record<string, unknown> = {};
  if (a.date) slotPreference.date = a.date;
  if (a.weekday !== undefined) slotPreference.weekday = a.weekday;
  if (a.period) slotPreference.period = a.period;
  if (a.earliest) slotPreference.earliest = true;
  if (a.nextWeek) slotPreference.nextWeek = true;
  if (a.minHour !== undefined) slotPreference.minHour = a.minHour;
  if (Object.keys(slotPreference).length) seed.slotPreference = slotPreference;
  if (a.specialty) seed.specialtyQuery = a.specialty;
  if (a.professionalQuery) { seed.professionalQuery = a.professionalQuery; seed.professionalAny = false; }
  if (a.professionalAny) seed.professionalAny = true;
  if (a.modality) seed.modality = a.modality;
  if (a.convenioName) seed.convenioName = a.convenioName;
  if (a.consultationType) seed.consultationType = a.consultationType;
  if (a.referredPatient) seed.referredPatient = a.referredPatient;
  return seed;
}
