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

patch('src/app/dashboard/autoreply/page.tsx', [
    ('toast.error(error.message || "Error fetching auto-replies")', 'toast.error(error.message || "Erro ao buscar respostas automáticas")'),
    ('toast.error("Keyword and either response or media URL are required")', 'toast.error("A palavra-chave e uma resposta ou URL de mídia são obrigatórias")'),
    ('toast.success("Auto-reply rule created")', 'toast.success("Regra de resposta automática criada")'),
    ('toast.error(error.message || "Error creating auto-reply")', 'toast.error(error.message || "Erro ao criar resposta automática")'),
    ('toast.success("Auto-reply deleted")', 'toast.success("Resposta automática excluída")'),
    ('toast.error(error.message || "Error deleting auto-reply")', 'toast.error(error.message || "Erro ao excluir resposta automática")'),
    ('toast.success("Auto-reply rule updated")', 'toast.success("Regra de resposta automática atualizada")'),
    ('toast.error(error.message || "Error updating auto-reply")', 'toast.error(error.message || "Erro ao atualizar resposta automática")'),
    ('>Auto Replies Builder</h1>', '>Construtor de respostas automáticas</h1>'),
    ('Setup rules to automatically respond to incoming messages.', 'Crie regras para responder automaticamente às mensagens recebidas.'),
    ('<DialogTitle>Create Auto-Reply Rule</DialogTitle>', '<DialogTitle>Criar regra de resposta automática</DialogTitle>'),
    ('<DialogDescription>Add a new keyword-based response.</DialogDescription>', '<DialogDescription>Adicione uma nova resposta baseada em palavra-chave.</DialogDescription>'),
    ('<Label>Keyword</Label>', '<Label>Palavra-chave</Label>'),
    ('placeholder="e.g. !help, ping"', 'placeholder="Ex.: !ajuda, ping"'),
    ('<Label>Match Type</Label>', '<Label>Tipo de correspondência</Label>'),
    ('<SelectItem value="EXACT">Exact Match</SelectItem>', '<SelectItem value="EXACT">Correspondência exata</SelectItem>'),
    ('<SelectItem value="CONTAINS">Contains</SelectItem>', '<SelectItem value="CONTAINS">Contém</SelectItem>'),
    ('<SelectItem value="STARTS_WITH">Starts With</SelectItem>', '<SelectItem value="STARTS_WITH">Começa com</SelectItem>'),
    ('<SelectItem value="REGEX">Regex Pattern</SelectItem>', '<SelectItem value="REGEX">Padrão regex</SelectItem>'),
    ('<Label>Select Trigger Audience</Label>', '<Label>Selecionar público do gatilho</Label>'),
    ('<SelectItem value="ALL">Everyone & Groups</SelectItem>', '<SelectItem value="ALL">Todos e grupos</SelectItem>'),
    ('<SelectItem value="PRIVATE">Private Chats Only</SelectItem>', '<SelectItem value="PRIVATE">Somente conversas privadas</SelectItem>'),
    ('<SelectItem value="GROUP">Group Chats Only</SelectItem>', '<SelectItem value="GROUP">Somente conversas em grupo</SelectItem>'),
    ('<Label>Reply Message (Optional)</Label>', '<Label>Mensagem de resposta (opcional)</Label>'),
    ('placeholder="Thank you for your message! Our team will get back to you shortly."', 'placeholder="Obrigado pela sua mensagem! Nossa equipe retornará em breve."'),
    ('<Label>Media URL (Optional)</Label>', '<Label>URL da mídia (opcional)</Label>'),
    ('placeholder="https://example.com/image.jpg"', 'placeholder="https://exemplo.com/imagem.jpg"'),
    ('<Label>Media Type</Label>', '<Label>Tipo de mídia</Label>'),
    ('<SelectItem value="image">Image</SelectItem>', '<SelectItem value="image">Imagem</SelectItem>'),
    ('<SelectItem value="video">Video</SelectItem>', '<SelectItem value="video">Vídeo</SelectItem>'),
    ('<SelectItem value="document">Document</SelectItem>', '<SelectItem value="document">Documento</SelectItem>'),
    ('New Rule', 'Nova regra'),
    ('>Cancel</Button>', '>Cancelar</Button>'),
    ('"Save Rule"}', '"Salvar regra"}'),
    ('<h3 className="text-lg font-semibold">No auto-replies configured</h3>', '<h3 className="text-lg font-semibold">Nenhuma resposta automática configurada</h3>'),
    ('You haven\'t set up any automated responses yet.', 'Você ainda não configurou nenhuma resposta automática.'),
    ('>Create your first rule</Button>', '>Criar sua primeira regra</Button>'),
    ('Includes Media Attachment', 'Inclui anexo de mídia'),
    ('<DialogTitle>Edit Auto-Reply Rule</DialogTitle>', '<DialogTitle>Editar regra de resposta automática</DialogTitle>'),
    ('<DialogDescription>Modify the keyword-based response rule.</DialogDescription>', '<DialogDescription>Modifique a regra de resposta baseada em palavra-chave.</DialogDescription>'),
    ('placeholder="Response text..."', 'placeholder="Texto da resposta..."'),
    ('"Save Changes"}', '"Salvar alterações"}'),
    ('<AlertDialogTitle>Delete Rule?</AlertDialogTitle>', '<AlertDialogTitle>Excluir regra?</AlertDialogTitle>'),
    ('Are you sure you want to delete the auto-reply for keyword <strong>{rule.keyword}</strong>? This action cannot be undone.', 'Tem certeza de que deseja excluir a resposta automática da palavra-chave <strong>{rule.keyword}</strong>? Esta ação não pode ser desfeita.'),
    ('<AlertDialogCancel>Cancel</AlertDialogCancel>', '<AlertDialogCancel>Cancelar</AlertDialogCancel>'),
    ('>\n                                                        Delete\n', '>\n                                                        Excluir\n'),
])
