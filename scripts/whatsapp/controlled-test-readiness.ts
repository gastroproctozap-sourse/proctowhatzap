export type PreparationSnapshot = {
  sessionId: string; sessionFound: boolean; status: string; aiEnabled: boolean;
  automationEnabled: boolean; testOnly: boolean; allowedJids: string[];
  globalAiEnabled: boolean; llmConfigured: boolean; historyConfigured: boolean;
  production: boolean; contact?: string;
};
export function parsePreparationArguments(args: string[]) {
  let sessionId = "demo-ai-procto-gastro"; let contact: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const option = args[index]; const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error("Informe o valor de --session-id ou --contact.");
    if (option === "--session-id") sessionId = value;
    else if (option === "--contact") {
      const digits = value.replace(/[+ ().-]/g, "");
      if (!/^\d{12,15}$/.test(digits)) throw new Error("Contato inválido. Use DDI e DDD.");
      contact = digits + "@s.whatsapp.net";
    } else throw new Error("Opção não permitida. Esta ferramenta não ativa sessões nem envia mensagens.");
  }
  if (!/^demo-ai-[a-z0-9-]+$/.test(sessionId)) throw new Error("Use exclusivamente uma sessão de teste demo-ai-.");
  return { sessionId, contact };
}
export function assessPreparation(input: PreparationSnapshot) {
  const checks = {
    sessionExists: input.sessionFound,
    demoSession: /^demo-ai-[a-z0-9-]+$/.test(input.sessionId),
    stopped: input.status === "STOPPED",
    globalAiDisabled: !input.globalAiEnabled,
    sessionAiDisabled: !input.aiEnabled,
    automationsDisabled: !input.automationEnabled,
    testOnly: input.testOnly,
    noContactsReleased: input.allowedJids.length === 0,
    llmConfigured: input.llmConfigured,
    historyConfigured: input.historyConfigured,
    nonProduction: !input.production,
  };
  return {
    sessionId: input.sessionId,
    status: input.status,
    checks,
    prepared: Object.values(checks).every(Boolean),
    activationAuthorized: false,
    contactProvided: Boolean(input.contact),
    contactMasked: input.contact ? "***" + input.contact.split("@")[0].slice(-4) : null,
    canStartRealTest: false,
    next: input.contact ? "Aguardar autorização específica para liberar este contato, conectar a sessão e habilitar o teste." : "Informar contato de teste e obter autorização específica antes de conectar ou habilitar a sessão.",
  };
}
export const controlledScenarios = [
  "Pergunta geral respondida pelo RAG, sem exigir identificação.",
  "Solicitação de consulta inicia identificação pelo telefone como candidato, sem validar identidade.",
  "Dados fictícios recebidos uma vez; identificação permanece pendente da recepção.",
  "Consulta informativa de agenda sem criar ou confirmar agendamento.",
  "Comando exclusivo e auto-reply não geram resposta concorrente do LLM.",
  "Reenvio da mesma mensagem não duplica resposta.",
  "Pedido de atendente ou intervenção humana interrompe respostas automáticas.",
  "Falha ou envio incerto encerra o teste e exige revisão, sem reenvio automático.",
];
