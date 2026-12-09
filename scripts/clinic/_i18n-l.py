import io

def patch(p, pairs):
    s = io.open(p, encoding='utf-8').read()
    miss = []
    for a, b in pairs:
        if a not in s:
            miss.append(a)
            continue
        s = s.replace(a, b)
    io.open(p, 'w', encoding='utf-8').write(s)
    print(p, 'done', len(miss))
    for m in miss:
        print('  MISS:', m[:90])

patch('src/app/dashboard/webhooks/page.tsx', [
    ('toast.success("New API key generated!")', 'toast.success("Nova chave de API gerada!")'),
    ('toast.error("Failed to generate API key")', 'toast.error("Falha ao gerar a chave de API")'),
    ('toast.success("Webhook test successful!")', 'toast.success("Teste de webhook bem-sucedido!")'),
    ('toast.error(`Webhook test failed: ${data?.data?.error || "Unknown error"}`)', 'toast.error(`Teste de webhook falhou: ${data?.data?.error || "Erro desconhecido"}`)'),
    ('toast.error("Failed to test webhook")', 'toast.error("Falha ao testar o webhook")'),
    ('toast.error("Name, URL, and at least one event are required")', 'toast.error("Nome, URL e pelo menos um evento são obrigatórios")'),
    ('toast.error("No active session selected")', 'toast.error("Nenhuma sessão ativa selecionada")'),
    ('toast.success("Webhook created!")', 'toast.success("Webhook criado!")'),
    ('toast.error("Failed to create webhook")', 'toast.error("Falha ao criar o webhook")'),
    ('toast.error("An error occurred")', 'toast.error("Ocorreu um erro")'),
    ('toast.success("Webhook updated!")', 'toast.success("Webhook atualizado!")'),
    ('toast.error("Failed to update webhook")', 'toast.error("Falha ao atualizar o webhook")'),
    ('toast.error("Failed to update webhook events")', 'toast.error("Falha ao atualizar os eventos do webhook")'),
    ('toast.success("Webhook deleted")', 'toast.success("Webhook excluído")'),
    ('toast.error("Failed to delete webhook")', 'toast.error("Falha ao excluir o webhook")'),
    ('toast.success("Copied to clipboard!")', 'toast.success("Copiado para a área de transferência!")'),
    # event labels
    ('{ id: "message.received", label: "Message Received", description: "When a new message is received" }', '{ id: "message.received", label: "Mensagem recebida", description: "Quando uma nova mensagem é recebida" }'),
    ('{ id: "message.sent", label: "Message Sent", description: "When a message is sent" }', '{ id: "message.sent", label: "Mensagem enviada", description: "Quando uma mensagem é enviada" }'),
    ('{ id: "message.status", label: "Message Status", description: "When message status changes (delivered, read)" }', '{ id: "message.status", label: "Status da mensagem", description: "Quando o status da mensagem muda (entregue, lida)" }'),
    ('{ id: "connection.update", label: "Connection Update", description: "When session connects/disconnects" }', '{ id: "connection.update", label: "Atualização de conexão", description: "Quando a sessão conecta/desconecta" }'),
    ('{ id: "group.update", label: "Group Update", description: "When group info changes" }', '{ id: "group.update", label: "Atualização de grupo", description: "Quando as informações do grupo mudam" }'),
    ('{ id: "group.participant", label: "Group Member", description: "When participants join, leave, or change roles" }', '{ id: "group.participant", label: "Membro do grupo", description: "Quando participantes entram, saem ou mudam de função" }'),
    ('{ id: "contact.update", label: "Contact Update", description: "When contact info changes" }', '{ id: "contact.update", label: "Atualização de contato", description: "Quando as informações do contato mudam" }'),
    ('{ id: "status.update", label: "Status/Story", description: "When a status is posted or viewed" }', '{ id: "status.update", label: "Status/Stories", description: "Quando um status é publicado ou visualizado" }'),
    ('{ id: "message.edited", label: "Message Edited", description: "When a message is edited" }', '{ id: "message.edited", label: "Mensagem editada", description: "Quando uma mensagem é editada" }'),
    ('{ id: "message.deleted", label: "Message Deleted", description: "When a message is revoked/deleted" }', '{ id: "message.deleted", label: "Mensagem excluída", description: "Quando uma mensagem é revogada/excluída" }'),
    ('d.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })', 'd.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })'),
    ('>Webhooks & API</h1>', '>Webhooks e API</h1>'),
    ('<Key className="h-5 w-5" /> API Key', '<Key className="h-5 w-5" /> Chave de API'),
    ('Use this key to authenticate API requests. Include it in the X-API-Key header.', 'Use esta chave para autenticar requisições da API. Inclua-a no cabeçalho X-API-Key.'),
    ('No API key generated', 'Nenhuma chave de API gerada'),
    ('{apiKey ? "Regenerate" : "Generate"}', '{apiKey ? "Regenerar" : "Gerar"}'),
    ('<AlertDialogTitle>Regenerate API Key?</AlertDialogTitle>', '<AlertDialogTitle>Regenerar chave de API?</AlertDialogTitle>'),
    ('<AlertDialogCancel>Cancel</AlertDialogCancel>', '<AlertDialogCancel>Cancelar</AlertDialogCancel>'),
    ('>Regenerate</AlertDialogAction>', '>Regenerar</AlertDialogAction>'),
    ('<Webhook className="h-5 w-5" /> Webhooks', '<Webhook className="h-5 w-5" /> Webhooks'),
    ('<CardTitle>New Webhook</CardTitle>', '<CardTitle>Novo webhook</CardTitle>'),
    ('<Label>Name</Label>', '<Label>Nome</Label>'),
    ('<Label>Webhook URL</Label>', '<Label>URL do webhook</Label>'),
    ('<Label>Secret (optional, for HMAC signature)</Label>', '<Label>Segredo (opcional, para assinatura HMAC)</Label>'),
    ('<Label>Events</Label>', '<Label>Eventos</Label>'),
    ('<Label className="text-xs">Events (click to toggle)</Label>', '<Label className="text-xs">Eventos (clique para alternar)</Label>'),
    ('>Cancel</Button>', '>Cancelar</Button>'),
    ('>Create Webhook</Button>', '>Criar webhook</Button>'),
    ('Loading...</p>', 'Carregando...</p>'),
    ('No webhooks configured for this session. Click "Add Webhook" to create one.', 'Nenhum webhook configurado para esta sessão. Clique em "Adicionar webhook" para criar um.'),
    ('<Plus className="h-4 w-4 mr-2" /> Add Webhook', '<Plus className="h-4 w-4 mr-2" /> Adicionar webhook'),
    ('{webhook.isActive ? "Active" : "Inactive"}', '{webhook.isActive ? "Ativo" : "Inativo"}'),
    ('>Edit</Button>', '>Editar</Button>'),
    ('                                                    Test\n', '                                                    Testar\n'),
    ('                                                    Logs\n', '                                                    Logs\n'),
    ('<DialogTitle>Edit Webhook</DialogTitle>', '<DialogTitle>Editar webhook</DialogTitle>'),
    ('<DialogDescription>Modify the webhook endpoint configuration and subscribed events.</DialogDescription>', '<DialogDescription>Modifique a configuração do endpoint do webhook e os eventos assinados.</DialogDescription>'),
    ('>Save Changes</Button>', '>Salvar alterações</Button>'),
    ('<AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>', '<AlertDialogTitle>Tem certeza absoluta?</AlertDialogTitle>'),
    ('This action cannot be undone. This will permanently delete the webhook configuration.', 'Esta ação não pode ser desfeita. Isso excluirá permanentemente a configuração do webhook.'),
    ('>Delete</AlertDialogAction>', '>Excluir</AlertDialogAction>'),
    ('placeholder="My Server"', 'placeholder="Meu servidor"'),
    ('placeholder="https://example.com/webhook"', 'placeholder="https://exemplo.com/webhook"'),
    ('placeholder="your-secret-key"', 'placeholder="sua-chave-secreta"'),
    ('<div>Status: {testResult.statusCode}</div>', '<div>Status: {testResult.statusCode}</div>'),
    ('<div>Error: {testResult.error}</div>', '<div>Erro: {testResult.error}</div>'),
    ('<summary className="cursor-pointer text-xs">Response Body</summary>', '<summary className="cursor-pointer text-xs">Corpo da resposta</summary>'),
])
