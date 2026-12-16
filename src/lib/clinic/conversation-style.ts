// Intenções sociais (saudação/despedida) e perguntas laterais durante fluxos.
// Padrões estritos: só mensagens que são essencialmente a intenção — respostas
// de fluxo (números, nomes, datas, "sim", preferências) nunca casam aqui.

export type SocialIntent = "greeting" | "farewell";

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const GREETING_ONLY =
  /^(oi+|ol[aá]+|e a[ií]|ei+|hey+|opa|salve|bom dia|boa tarde|boa noite|tudo bem|td bem)[\s!.,?]*(com (voce|vc|tudo)|tudo bem)?[\s!.,?]*$/i;

// Frases de encerramento após remover tokens de cortesia.
const FAREWELL_PHRASE =
  /^(era s[oó] isso|s[oó] isso|nada mais|n[aã]o precisa( de mais nada)?|pode deixar|tchau+|t[eé]+ mais|at[eé]+ (mais|logo|breve)|fui|vou nessa|era isso|s[oó] confirmando)[\s!.,?]*$/i;

// Cortesia removível: "obrigado", "valeu", "por nada", "pela atenção" etc.
const COURTESY_TOKEN =
  /\b(?:muito\s+)?(?:obrigad[oa]s?|valeu+|flw+|brigad[oa]s?|por favor|de nada|por nada|pela aten[cç][aã]o|pelo atendimento|pela ajuda|pelo tempo|tudo bem|beleza|blz|certo|ok)\b/gi;

// Token que caracteriza encerramento real — "ok"/"certo" sozinhos são ambíguos
// (podem confirmar etapa do fluxo) e não devem encerrar a conversa.
const STRONG_FAREWELL =
  /obrigad|valeu|flw|brigad|tchau|at[eé]\s|fui\b|nada mais|s[oó] isso|pode deixar|era isso|vou nessa|n[aã]o precisa/i;

export function detectSocialIntent(message: string): SocialIntent | null {
  const text = message.trim().replace(/\s+/g, " ");
  if (!text || text.length > 80) return null;
  if (GREETING_ONLY.test(text)) return "greeting";

  // Despedida: remove "não," inicial e tokens de cortesia; o que sobra deve ser
  // vazio ou uma frase de encerramento conhecida — e precisa haver token forte.
  let rest = text.toLowerCase().replace(/^(?:n[aã]o|agora n[aã]o)[,\s]+/, "");
  rest = rest.replace(COURTESY_TOKEN, " ").replace(/[\s!.,?]+/g, " ").trim();
  if (FAREWELL_PHRASE.test(rest)) return "farewell";
  if (!rest && STRONG_FAREWELL.test(text)) return "farewell";
  return null;
}

export const GREETING_REPLY =
  "Olá! Seja muito bem-vindo(a) à Procto Gastro. Sou a assistente virtual da clínica.\n\n" +
  "Posso ajudar você com:\n" +
  "• Agendamento de consultas, exames e procedimentos\n" +
  "• Dúvidas sobre convênios, preparos e informações da clínica\n" +
  "• Atendimento com a recepção, se preferir\n\n" +
  "Como posso ajudar você hoje?";

export const FAREWELL_REPLY =
  "Por nada! Foi um prazer atender você. A Procto Gastro está sempre à disposição — tenha um ótimo dia!";

// Texto persistido quando o paciente toca em "Ver opções" — suprimido no
// envio porque a lista interativa já é a mensagem visível.
export const MENU_OPTIONS_REPLY = "Aqui estão todas as opções do menu:";

// Oferta de continuidade exibida ao concluir uma solicitação ou confirmação.
export const CONTINUE_OFFER = "Posso ajudar você com mais alguma coisa?";

// Pergunta intermediária durante um fluxo ativo: precisa de "?" ou iniciar com
// palavra interrogativa, e não pode parecer resposta de fluxo (número, sim/não,
// preferência de horário, modalidade, nome de profissional etc.).
const SIDE_QUESTION_START =
  /^(quanto|qto|qt|oq|pq|dq|como|onde|qual|quais|quando|qdo|por ?que|porque|quem|tem|h[aá]|aceita|aceitam|funciona|funcionam|d[aá] para|e se|posso|poderia|sabe|informa|me (diz|fala|conta|explica)|voc[eê]s?|a cl[ií]nica|o dr|a dra|dr |dra )\b/i;

const FLOW_ANSWER_LIKE =
  /^(sim|n[aã]o|ok|okay|pode|quero|prefiro|primeira|retorno|particular|conv[eê]nio|convenio|unimed|amil|bradesco|hapvida|susep|seguro|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|manh[aã]|tarde|noite|\d)/i;

// Preferência de turno sozinha ("de manhã?", "segunda?") é resposta de fluxo.
// \b não funciona após vogais acentuadas — usa lookahead explícito.
const PREFERENCE_ONLY =
  /^(?:(?:de|pela|pelo|no|na|em|durante o|ao)\s+)*(?:manh[aã]|tarde|noite|segunda(?:-feira)?|ter[cç]a(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|s[aá]bado|domingo)(?=$|[\s!.,?])([\s!.,?]*(?:de manh[aã]|a tarde|a noite|pela manh[aã]|pela tarde|pela noite))?[\s!.,?]*$/i;

export function isSideQuestion(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 300) return false;
  const hasQuestionMark = /[?？]/.test(text);
  const startsInterrogative = SIDE_QUESTION_START.test(text);
  if (!hasQuestionMark && !startsInterrogative) return false;
  if (FLOW_ANSWER_LIKE.test(text)) return false;
  if (PREFERENCE_ONLY.test(text)) return false;
  return true;
}

// ---------- Intenção informativa sem "?" ----------
// Perguntas sobre preparo, preço, convênio, profissionais, exames etc. nem
// sempre trazem "?" ou início interrogativo ("gostaria de saber sobre o
// preparo da phmetria"). Devem ter prioridade sobre a continuação de um fluxo
// de agendamento — o estado é preservado e a retomada é oferecida depois.
const INFO_MARKER =
  /\b(preparo|preparos|jejum|valor|preco|preço|custa|custam|convenio|convênio|medico|médico|medicos|médicos|endereco|endereço|telefone|funcionamento|especialidade|aceita|aceitam|atende|atendem|cobre|cobertura|duvida|dúvida|resultado|resultados|laudo|atestado|exame de|informa[cç][a-zà-ú]*|gostaria de (?:saber|conhecer|informar)|queria (?:saber|conhecer)|quero saber|quer saber|preciso saber|saber sobre|me (?:conta|fala|explica|diz) sobre|ph[\s-]?metria|ph[\s-]?impedancia|manometria|colonoscopia|endoscopia|ultrassonografia|ultrassom|tomografia|raio-?x|holter|mapa)\b/i;

// Pedido explícito de agendamento não é pergunta informativa.
const SCHEDULE_REQUEST = /\b(agendar|agendamento|marcar|marca[cç][aã]o|marcacao|marcação)\b/i;

export function isInformationalIntent(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 300) return false;
  if (PREFERENCE_ONLY.test(text)) return false;
  if (SCHEDULE_REQUEST.test(text)) return false;
  // Resposta direta de fluxo ("quero retorno", "sim", "segunda") não é
  // pergunta — salvo quando traz marcador informativo explícito.
  if (FLOW_ANSWER_LIKE.test(text) && !INFO_MARKER.test(text)) return false;
  return INFO_MARKER.test(text);
}

// Resposta quando a pergunta lateral não encontra fonte aprovada: não usar o
// fallback "solicite humano" — o fluxo continua e a recepção pode ser oferecida.
export const SIDE_QUESTION_NO_SOURCE =
  "Não encontrei essa informação nas fontes aprovadas da clínica. ";

export const SIDE_QUESTION_FLOW_REMINDER =
  "\n\n_(Continuamos no seu agendamento — assim que quiser, responda à pergunta anterior para seguir.)_";

// ---------- Intenção composta: pergunta + intenção de agenda ----------
// Ex.: "Quero agendar consulta, mas antes: qual o valor?" — a pergunta é
// respondida via RAG e a intenção de agenda é oferecida como próximo passo.
const SCHEDULE_NOUN =
  /\b(agendar|agendamento|marcar|marcacao|marca[cç][aã]o|consulta[s]?|exame[s]?|procedimento[s]?)\b/;
const INTENT_VERB =
  /\b(quero|gostaria|preciso|pode|podemos|vamos|posso|poderia|tem como|da para|d[aá] para|como faco|como fa[cç]o|me ajuda|me ajude|verificar|verifica)\b/;

// Marcador de assunto informativo — a mensagem composta precisa conter uma
// pergunta de conhecimento de verdade, não apenas "?" ao final de um pedido
// de agenda ("Quero agendar com o gastro?").
const COMPOUND_INFO_MARKER =
  /\b(valor|preco|preço|custa|custam|preparo|preparos|jejum|convenio|convênio|endereco|endereço|telefone|funcionamento|resultado|resultados|laudo|atestado|documentos?|especialidade|aceita|aceitam|cobre|cobertura|estacionamento)\b/i;

// Pedido explícito de saber/perguntar sem "?" — cobre a forma
// "quero marcar com o gastro, mas antes queria saber o preço".
const KNOWLEDGE_ASK =
  /\b(queria saber|gostaria de (saber|conhecer|informar)|quer saber|preciso saber|precisava saber|saber (?:o|a|os|as|sobre|quanto|se|qual|quais|quando|onde|quem|como|pq|por ?que)|informa[cç][a-zà-ú]*|me (?:conta|fala|explica|diz) sobre|tirar (?:uma )?d[uú]vida|d[uú]vida|perguntar|me explica|esclarecer)\b/i;

export function isCompoundQuestionWithScheduling(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 500) return false;
  const n = norm(text);
  if (!SCHEDULE_NOUN.test(n) || !INTENT_VERB.test(n)) return false;
  if (/[?？]/.test(text)) return COMPOUND_INFO_MARKER.test(n) || KNOWLEDGE_ASK.test(n);
  return KNOWLEDGE_ASK.test(n);
}

export const SCHEDULE_OFFER_SUFFIX =
  "\n\nSe quiser, já posso verificar os horários disponíveis — é só me dizer a especialidade e sua preferência.";

// ---------- Pergunta composta: múltiplas solicitações informativas ----------
// "Tem estacionamento? Quanto custa a consulta?" junta dois assuntos — uma
// resposta direta de item único descartaria metade da pergunta. Compostas
// vão ao LLM com todas as fontes; respostas diretas ficam restritas a
// pergunta de assunto único.
export function isCompoundKnowledgeQuestion(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 500) return false;
  const marks = text.match(/[?？]/g)?.length ?? 0;
  if (marks >= 2) return true;
  // Sem "?" duplo: duas cláusulas com marcador informativo próprio
  // ("tem estacionamento e me fala o preço da consulta").
  const segments = text.split(/[.!?;]+|\s+e\s+/i).map(s => s.trim()).filter(s => s.length > 3);
  if (segments.length < 2) return false;
  const infoClause = segments.filter(s => isSideQuestion(s) || isInformationalIntent(s) || KNOWLEDGE_ASK.test(s));
  return infoClause.length >= 2;
}

// Trecho estável da oferta — usado para reconhecer que a última resposta do
// assistente propôs continuar o agendamento (resposta "sim"/"não").
export const SCHEDULE_OFFER_TAG = "posso verificar os horários disponíveis";

// Aceite/recusa da oferta de agendamento — mesma disciplina do handoff:
// mensagem inteira, sem casar "sim" dentro de frase maior. Cobre formas
// afirmativas compostas ("sim, pode verificar os horários", "pode procurar
// para mim", "tem algum horário?", "quero ver") — sempre a mensagem toda,
// nunca um trecho.
const SCHEDULE_TOKEN =
  "(?:sim|s+|claro|isso|perfeito|certinho|certo|show|blz|beleza|uhum|aham|positivo|ok|okay|bora|vamos|manda|pode|podem|quero|gostaria|preciso|verifica|verificar|verifique|procura|procurar|procure|veja|ver|olha|olhar|mostra|mostrar|mostre|tem|há|ha|ser|por|favor|pfv|os|as|o|a|um|uma|uns|umas|algum|alguma|disponiveis|disponível|disponíveis|hor[aá]rios?|vagas?|op[cç](?:[oõ]es?|[aã]o(?:es)?)|agenda|para|pra|mim|aí|ai)";
const SCHEDULE_ACCEPT = new RegExp(`^(?:${SCHEDULE_TOKEN}[\\s,!.?]*)+$`, "i");
const SCHEDULE_DECLINE =
  /^(n[aã]o|nao|num|nops|agora n[aã]o|n[aã]o obrigado|n[aã]o precisa|depois|prefiro n[aã]o|deixa|agora n[aã]o)[\s!.,?]*$/i;

export function isScheduleOfferAccept(message: string): boolean {
  return SCHEDULE_ACCEPT.test(message.trim());
}
export function isScheduleOfferDecline(message: string): boolean {
  return SCHEDULE_DECLINE.test(message.trim());
}

export const SCHEDULE_OFFER_DECLINE_REPLY =
  "Sem problema! Quando quiser agendar, é só me chamar por aqui. A Procto Gastro está à disposição.";

// ---------- Abreviações comuns de WhatsApp ----------
// Expandidas apenas para busca RAG/LLM — o texto original é preservado no histórico.
const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\bqto\b/gi, "quanto"], [/\bqt\b/gi, "quanto"], [/\boq\b/gi, "o que"], [/\bdq\b/gi, "de quanto"],
  [/\bpq\b/gi, "porque"], [/\bdps\b/gi, "depois"], [/\bqdo\b/gi, "quando"],
  [/\bvc\b/gi, "voce"], [/\bvcs\b/gi, "voces"], [/\btd\b/gi, "tudo"],
  [/\bblz\b/gi, "beleza"], [/\bmsm\b/gi, "mesmo"], [/\bpfv\b/gi, "por favor"],
  [/\bcm\b/gi, "com"], [/\bqnd\b/gi, "quando"], [/\bhj\b/gi, "hoje"],
  // Grafias de exames frequentes: "ph metria"/"ph-metria" → "phmetria".
  [/\bph[\s-]metria\b/gi, "phmetria"], [/\bph[\s-]impedancia\b/gi, "phimpedancia"],
  [/\braio[\s-]?x\b/gi, "raio-x"],
];

export function expandAbbreviations(text: string): string {
  let out = text;
  for (const [re, rep] of ABBREVIATIONS) out = out.replace(re, rep);
  return out;
}

// ---------- Continuidade pós-solicitação ----------
// Pedido de alteração de horário/agenda já registrada: nunca é respondido
// pelo RAG nem altera a solicitação automaticamente — vai à recepção.
const SCHEDULE_CHANGE =
  /\b(mudar|trocar|alterar|remarcar|adiar|adiant\w*|antecip\w*|desmarcar|cancelar|outro hor[aá]rio|troca de hor[aá]rio|quero o hor[aá]rio|hor[aá]rio das?\s*\d|mudar o hor[aá]rio|trocar o hor[aá]rio)\b/i;

export function isScheduleChangeRequest(message: string): boolean {
  const text = message.trim();
  if (!text || text.length > 300) return false;
  return SCHEDULE_CHANGE.test(text);
}

// "Sim" após a oferta de continuidade → pergunta natural sobre a próxima
// necessidade (não vai ao RAG).
export const NEXT_NEED_REPLY =
  "Perfeito! Como posso ajudar agora? Posso verificar outros horários, esclarecer valores, preparos ou convênios — ou te encaminhar à recepção, se preferir.";

// Pedido de alteração: resposta operacional honesta — a troca exige
// verificação de disponibilidade e confirmação da recepção.
export const SCHEDULE_CHANGE_REPLY =
  "Entendi — você quer ajustar o horário da sua solicitação. Como a alteração precisa ser verificada pela recepção (disponibilidade e confirmação), não posso trocar automaticamente. Posso verificar novos horários para você: é só me dizer que deseja agendar, ou diga que quer falar com um atendente.";

// ---------- Oferta de atendimento humano ----------
// Quando a última resposta do assistente ofereceu transferência ("posso te
// encaminhar à recepção?", "...se preferir"), um "sim" aceita o handoff e um
// "não" recusa — nunca caem no fallback RAG. A oferta precisa ser explícita:
// alvo humano + verbo de transferência + modalidade de aceite/pergunta.
const HUMAN_TARGET = /\b(atendente|atendimento humano|recep[cç][aã]o|recepcionista|operador|pessoa|humano)\b/i;
const HUMAN_OFFER_ACT = /\b(encaminh\w*|transfer\w*|cham\w*|direcion\w*|conect\w*|falar com|falo com|atendimento humano)\b/i;
const HUMAN_OFFER_MODAL = /(\?|\bse preferir\b|\bse quiser\b|\bposso\b|\bquer que eu\b|\bdeseja\b|\bgostaria\b|\bdiga que quer\b|\bbasta (?:dizer|me dizer|responder)\b)/i;

export function isHumanHandoffOffer(message: string): boolean {
  const text = (message ?? "").trim();
  if (!text || text.length > 1500) return false;
  return HUMAN_TARGET.test(text) && HUMAN_OFFER_ACT.test(text) && HUMAN_OFFER_MODAL.test(text);
}

// Aceite/recusa restritos à mensagem inteira — "sim" no meio de uma frase
// maior não é tratado como confirmação da transferência.
const HUMAN_ACCEPT =
  /^(sim|s+|pode|pode ser|quero|quero sim|sim por favor|sim quero|claro|isso|isso mesmo|bora|vamos|manda|perfeito|certinho|certo|show|blz|beleza|uhum|aham|positivo|pode transferir|pode encaminhar|pode chamar|quero falar)[\s!.,?]*$/i;
const HUMAN_DECLINE =
  /^(n[aã]o|nao|num|nops|agora n[aã]o|n[aã]o obrigado|n[aã]o precisa|n[aã]o vale|depois|prefiro n[aã]o|deixa)[\s!.,?]*$/i;

export function isHumanHandoffAccept(message: string): boolean {
  return HUMAN_ACCEPT.test(message.trim());
}
export function isHumanHandoffDecline(message: string): boolean {
  return HUMAN_DECLINE.test(message.trim());
}

export const HUMAN_ACCEPT_REPLY =
  "Perfeito! Vou te encaminhar para um atendente da recepção. Em instantes, nossa equipe continua o atendimento por aqui. Obrigado pela espera!";
export const HUMAN_DECLINE_REPLY =
  "Sem problema! Seguimos por aqui — se mudar de ideia, é só me dizer que eu te encaminho à recepção.";

// ---------- Navegação de menu e encerramento ----------
// Menu principal canônico — exibido quando o paciente pede "menu"/"voltar"
// de dentro de um fluxo. A opção 5 encerra o atendimento. O welcomeMessage
// do BotConfig (primeiro contato) deve espelhar estas opções.
export const MAIN_MENU_REPLY =
  "Menu principal:\n\n" +
  "1️⃣ Exames — agendamento, preparo e dúvidas\n" +
  "2️⃣ Consultas — novas consultas e retornos\n" +
  "3️⃣ Procedimentos — cirurgias e procedimentos\n" +
  "4️⃣ Outros assuntos — financeiro, localização, horários e atendente\n" +
  "5️⃣ Sair — encerrar o atendimento\n\n" +
  "Digite o número da opção desejada, *menu* para voltar ou *sair* para encerrar.";

// Dica anexada a toda resposta com opções numeradas (especialidades,
// exames, horários etc.) — cobre menus presentes e futuros sem editar
// cada template. "menu"/"sair" são comandos, não dígitos: nunca colidem
// com a numeração das listas.
export const MENU_HINT_SUFFIX =
  "\n\n_(Digite *menu* para voltar ao início ou *sair* para encerrar.)_";
export function withMenuHint(text: string): string {
  return text.includes("️⃣") && !hasMenuHint(text) ? text + MENU_HINT_SUFFIX : text;
}

// Rodapé padrão de TODA resposta do bot — aplicado uma única vez na
// camada de envio (runtime), cobrindo fluxos, RAG, erros e comandos sem
// editar cada template. Não adiciona em texto vazio (ex.: payload só
// interativo) nem duplica quando a dica já está presente.
export function ensureMenuHint(text: string): string {
  if (!text.trim() || hasMenuHint(text)) return text;
  return text + MENU_HINT_SUFFIX;
}

// Já existe orientação de navegação no texto? Cobre o sufixo padrão e a
// redação do menu principal ("*menu* para voltar ou *sair* para encerrar").
function hasMenuHint(text: string): boolean {
  return text.includes("para voltar ao início")
    || /\*?sair\*?\s+para\s+encerrar/i.test(text);
}

// Comandos de navegação: "menu"/"voltar"/"início" retornam ao menu
// principal de qualquer estágio; "sair"/"encerrar" pedem confirmação.
// Restringe à mensagem inteira para não capturar respostas de fluxo
// ("quero ver o menu de exames" não é comando).
export function isMenuBackCommand(message: string): boolean {
  return /^(menu|menu principal|menu inicial|voltar|voltar ao menu|inicio|in[ií]cio|op[cç][oõ]es|principal)[\s!.,?]*$/i.test(message.trim());
}

export function isExitCommand(message: string): boolean {
  return /^(?:(?:quero|vou|pode|me deixa|por favor)[\s,]+)?(sair|sa[ií]r|encerrar?|finalizar?|terminar?|exit)[\s!.,?]*$/i.test(message.trim());
}

// Pergunta de confirmação de encerramento — o marcador estável permite
// reconhecer a resposta "1-sim / 2-não" sem estado extra (mesmo padrão
// das ofertas de handoff/agenda).
export const EXIT_CONFIRM_TAG = "deseja encerrar a conversa";
export const EXIT_CONFIRM_REPLY =
  "Certo! Antes de encerrar, só confirmando:\n\n" +
  "Deseja encerrar a conversa com a assistente virtual?\n\n" +
  "1️⃣ Sim, encerrar\n2️⃣ Não, continuar no atendimento";
export const EXIT_DECLINE_REPLY =
  "Tudo bem! Seguimos com seu atendimento — pode continuar de onde paramos.";

export function exitConfirmVerdict(message: string): "accept" | "decline" | null {
  const t = message.trim();
  // Declínio primeiro: "não quero sair", "continuar", "deixa" nunca são aceite.
  if (/^(2|dois|2️⃣|n[aã]o|nao|continuar|continua|seguir|deixa|n[aã]o quero|n[aã]o precisa|agora n[aã]o)[\s!.,?]*$/i.test(t)) return "decline";
  if (/^(1|um|1️⃣|s\+?|sim|isso|pode|quero|encerrar|finalizar|sim encerrar|confirmo|confirmar|sair|quero sair|pode sair|quero encerrar|pode encerrar|pode finalizar|finalizar)[\s!.,?]*$/i.test(t)) return "accept";
  if (/\b(continuar|continua|seguir|deixa|espera)\b/i.test(t)) return "decline";
  if (/\bn[aã]o\b/i.test(t)) return "decline";
  // Composto: "sim, encerrar", "quero sair da conversa", "pode finalizar sim"
  if (/\b(sim|quero|pode|confirmo|sair|encerrar|finalizar)\b/i.test(t) && !/\bn[aã]o\b/i.test(t)) return "accept";
  return null;
}
