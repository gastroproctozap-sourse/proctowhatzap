// Dataset rotulado do baseline RAG — compartilhado por rag-eval.ts e rag-eval-hybrid.ts.
export const DOC_KEYS = [
  "VALOR DE CONSULTAS", "VALOR DE EXAMES", "ESTACIONAMENTO", "SOBRE A CLINICA",
  "ENDEREÇO", "CONVÊNIO", "PREÇO GASTROENTEROLOGIA", "DR ACÁCIO",
  "MANOMETRIA ANORRETAL", "MANOMETRIA ESOFAGICA", "PH METRIA",
  "ORIENTAÇÕES APÓS EXAME", "LIGADURA ELÁSTICA",
] as const;
export type DocKey = typeof DOC_KEYS[number];

export type Case = { q: string; gold: Partial<Record<DocKey, 1 | 2>>; note?: string };
export const CASES: Case[] = [
  // --- convênios ---
  { q: "quais convênios a clínica aceita?", gold: { "CONVÊNIO": 2 } },
  { q: "vocês atendem unimed?", gold: { "CONVÊNIO": 2 } },
  { q: "tem convênio? quais planos?", gold: { "CONVÊNIO": 2 } },
  { q: "atende amil?", gold: { "CONVÊNIO": 1 }, note: "AMIL não está na lista — resposta correta é citar a lista" },
  { q: "qual convênio é o geap?", gold: { "CONVÊNIO": 2 } },
  // --- médicos / especialidades ---
  { q: "quem é o médico da clínica?", gold: { "DR ACÁCIO": 2, "SOBRE A CLINICA": 1 } },
  { q: "quais médicos atendem na proctogastro?", gold: { "DR ACÁCIO": 2, "SOBRE A CLINICA": 1 } },
  { q: "o Dr Acácio é gastroenterologista?", gold: { "DR ACÁCIO": 2 } },
  { q: "quais especialidades a clínica tem?", gold: { "SOBRE A CLINICA": 2 } },
  { q: "a clínica faz cirurgia bariátrica?", gold: { "SOBRE A CLINICA": 2 } },
  { q: "a proctogastro trata hemorroidas?", gold: { "SOBRE A CLINICA": 2 } },
  // --- preços de consultas ---
  { q: "quanto custa uma consulta particular?", gold: { "VALOR DE CONSULTAS": 2, "PREÇO GASTROENTEROLOGIA": 1 }, note: "fontes conflitam: R$900 vs R$650" },
  { q: "qual o valor da consulta com clínico?", gold: { "VALOR DE CONSULTAS": 2, "PREÇO GASTROENTEROLOGIA": 1 } },
  { q: "preço da consulta médica", gold: { "VALOR DE CONSULTAS": 2, "PREÇO GASTROENTEROLOGIA": 1 } },
  { q: "quanto custa consulta com o dr acacio?", gold: { "VALOR DE CONSULTAS": 2, "DR ACÁCIO": 1 } },
  { q: "valor da consulta nutricionista", gold: { "VALOR DE CONSULTAS": 2 } },
  { q: "consulta domiciliar preço", gold: { "VALOR DE CONSULTAS": 2 } },
  // --- preços de exames ---
  { q: "quanto custa a manometria?", gold: { "VALOR DE EXAMES": 2 } },
  { q: "valor da phmetria", gold: { "VALOR DE EXAMES": 2 } },
  { q: "preço da endoscopia", gold: { "VALOR DE EXAMES": 2 } },
  { q: "quanto custa a colonoscopia?", gold: { "VALOR DE EXAMES": 2 } },
  { q: "valor da retossigmoidoscopia", gold: { "VALOR DE EXAMES": 2 } },
  { q: "preço do ultrassom", gold: { "VALOR DE EXAMES": 2 } },
  { q: "quanto custa a impedanciometria?", gold: { "VALOR DE EXAMES": 2 } },
  { q: "valor da ligadura elástica", gold: { "VALOR DE EXAMES": 2, "LIGADURA ELÁSTICA": 1 } },
  // --- preparos ---
  { q: "o que preciso fazer antes da manometria anorretal?", gold: { "MANOMETRIA ANORRETAL": 2 } },
  { q: "preparo da ph metria", gold: { "PH METRIA": 2 } },
  { q: "preparo da manometria esofágica", gold: { "MANOMETRIA ESOFAGICA": 2 } },
  { q: "o que comer depois da colonoscopia?", gold: { "ORIENTAÇÕES APÓS EXAME": 2 } },
  { q: "posso tomar café antes do exame de phmetria?", gold: { "PH METRIA": 2 } },
  { q: "preciso de jejum para a manometria esofágica?", gold: { "MANOMETRIA ESOFAGICA": 2 } },
  // --- pós-exame / procedimentos ---
  { q: "o que fazer depois do exame?", gold: { "ORIENTAÇÕES APÓS EXAME": 2 } },
  { q: "cuidados após ligadura elástica", gold: { "LIGADURA ELÁSTICA": 2, "ORIENTAÇÕES APÓS EXAME": 1 } },
  { q: "dieta depois da dilatação do esôfago", gold: { "LIGADURA ELÁSTICA": 2 } },
  { q: "sinais de alerta depois da colonoscopia", gold: { "LIGADURA ELÁSTICA": 2, "ORIENTAÇÕES APÓS EXAME": 1 } },
  // --- endereço / local ---
  { q: "qual o endereco da clinica", gold: { "ENDEREÇO": 2 } },
  { q: "como chegar na proctogastro", gold: { "ENDEREÇO": 2, "SOBRE A CLINICA": 1 } },
  { q: "onde fica a clínica?", gold: { "ENDEREÇO": 2 } },
  { q: "tem estacionamento?", gold: { "ESTACIONAMENTO": 2 } },
  // --- erros ortográficos / sinônimos / siglas ---
  { q: "preparo da mnometria", gold: { "MANOMETRIA ANORRETAL": 2, "MANOMETRIA ESOFAGICA": 1 }, note: "typo: manometria ambígua" },
  { q: "preco da colonoscopia", gold: { "VALOR DE EXAMES": 2 } },
  { q: "exame de ph", gold: { "VALOR DE EXAMES": 1, "PH METRIA": 2 } },
  { q: "ligadura hemorroida valor", gold: { "VALOR DE EXAMES": 2 } },
  { q: "estomago dói depois da endoscopia", gold: { "ORIENTAÇÕES APÓS EXAME": 1 } },
  { q: "quanto é a consulta gastro", gold: { "PREÇO GASTROENTEROLOGIA": 2, "VALOR DE CONSULTAS": 1 } },
  // --- sem resposta na base (falso positivo) ---
  { q: "vocês fazem exame de sangue?", gold: {}, note: "sem documento — esperado não recuperar nada relevante" },
  { q: "qual o horário do almoço?", gold: {} },
  { q: "a clínica aceita pets?", gold: {} },
];
