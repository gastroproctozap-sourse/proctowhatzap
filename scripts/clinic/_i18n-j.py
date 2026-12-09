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

patch('src/app/dashboard/labels/page.tsx', [
    ('toast.error(data.message || "Failed to load labels")', 'toast.error(data.message || "Falha ao carregar as etiquetas")'),
    ('toast.error("Error fetching labels")', 'toast.error("Erro ao buscar etiquetas")'),
    ('toast.error("Label name is required")', 'toast.error("O nome da etiqueta é obrigatório")'),
    ('toast.success("Label created successfully")', 'toast.success("Etiqueta criada com sucesso")'),
    ('toast.error(data.message || "Failed to create label")', 'toast.error(data.message || "Falha ao criar a etiqueta")'),
    ('toast.error("Error creating label")', 'toast.error("Erro ao criar a etiqueta")'),
    ('toast.success("Label updated successfully")', 'toast.success("Etiqueta atualizada com sucesso")'),
    ('toast.error(data.message || "Failed to update label")', 'toast.error(data.message || "Falha ao atualizar a etiqueta")'),
    ('toast.error("Error updating label")', 'toast.error("Erro ao atualizar a etiqueta")'),
    ('toast.success("Label deleted successfully")', 'toast.success("Etiqueta excluída com sucesso")'),
    ('toast.error(data.message || "Failed to delete label")', 'toast.error(data.message || "Falha ao excluir a etiqueta")'),
    ('toast.error("Error deleting label")', 'toast.error("Erro ao excluir a etiqueta")'),
    ('toast.success("Chat assigned to label")', 'toast.success("Conversa atribuída à etiqueta")'),
    ('toast.error(data.message || "Failed to assign label")', 'toast.error(data.message || "Falha ao atribuir a etiqueta")'),
    ('toast.error("Error assigning label")', 'toast.error("Erro ao atribuir a etiqueta")'),
    ('toast.success("Chat removed from label")', 'toast.success("Conversa removida da etiqueta")'),
    ('toast.error("Failed to remove label")', 'toast.error("Falha ao remover a etiqueta")'),
    ('toast.error("Error removing label")', 'toast.error("Erro ao remover a etiqueta")'),
    ('<Label>Color</Label>', '<Label>Cor</Label>'),
    ('>Chat Labels</h1>', '>Etiquetas de conversas</h1>'),
    ('Organize chats with color-coded labels. Click a label to manage assigned chats.', 'Organize conversas com etiquetas coloridas. Clique em uma etiqueta para gerenciar as conversas atribuídas.'),
    ('New Label', 'Nova etiqueta'),
    ('<DialogTitle>Create New Label</DialogTitle>', '<DialogTitle>Criar nova etiqueta</DialogTitle>'),
    ('<DialogDescription>Add a new color-coded label for organizing chats.</DialogDescription>', '<DialogDescription>Adicione uma nova etiqueta colorida para organizar conversas.</DialogDescription>'),
    ('<Label>Label Name</Label>', '<Label>Nome da etiqueta</Label>'),
    ('placeholder="e.g. VIP Customer"', 'placeholder="Ex.: Cliente VIP"'),
    ('>Cancel</Button>', '>Cancelar</Button>'),
    ('Create Label\n', 'Criar etiqueta\n'),
    ('>No labels found</h3>', '>Nenhuma etiqueta encontrada</h3>'),
    ('You haven\'t created any chat labels yet.', 'Você ainda não criou nenhuma etiqueta de conversa.'),
    ('>Create your first label</Button>', '>Criar sua primeira etiqueta</Button>'),
    ('{label._count.chatLabels} chat{label._count.chatLabels !== 1 ? "s" : ""}', '{label._count.chatLabels} {label._count.chatLabels === 1 ? "conversa" : "conversas"}'),
    ('Assign\n', 'Atribuir\n'),
    ('<AlertDialogTitle>Delete label?</AlertDialogTitle>', '<AlertDialogTitle>Excluir etiqueta?</AlertDialogTitle>'),
    ('This will permanently delete the <strong>{label.name}</strong> label and remove it from all assigned chats.', 'Isso excluirá permanentemente a etiqueta <strong>{label.name}</strong> e a removerá de todas as conversas atribuídas.'),
    ('<AlertDialogCancel>Cancel</AlertDialogCancel>', '<AlertDialogCancel>Cancelar</AlertDialogCancel>'),
    ('>\n                                                    Delete\n', '>\n                                                    Excluir\n'),
    ('Loading chats...', 'Carregando conversas...'),
    ('No chats assigned to this label yet.', 'Nenhuma conversa atribuída a esta etiqueta ainda.'),
    ('/> Assign a chat', '/> Atribuir uma conversa'),
    ('title="Remove from label"', 'title="Remover da etiqueta"'),
    ('<DialogTitle>Edit Label</DialogTitle>', '<DialogTitle>Editar etiqueta</DialogTitle>'),
    ('<DialogDescription>Update the label name or color.</DialogDescription>', '<DialogDescription>Atualize o nome ou a cor da etiqueta.</DialogDescription>'),
    ('Save Changes', 'Salvar alterações'),
    ('<DialogTitle>Assign Chat to Label</DialogTitle>', '<DialogTitle>Atribuir conversa à etiqueta</DialogTitle>'),
    ('<DialogDescription>Search for a contact or enter a JID to assign to this label.</DialogDescription>', '<DialogDescription>Busque um contato ou digite um JID para atribuir a esta etiqueta.</DialogDescription>'),
    ('placeholder="Search contacts or enter JID..."', 'placeholder="Buscar contatos ou digitar JID..."'),
    ('>Unknown</p>', '>Desconhecido</p>'),
    ('>Assign</Badge>', '>Atribuir</Badge>'),
    ('<p className="text-sm text-muted-foreground">No contacts found</p>', '<p className="text-sm text-muted-foreground">Nenhum contato encontrado</p>'),
    ('Assign &quot;{contactSearch.trim()}&quot; directly', 'Atribuir &quot;{contactSearch.trim()}&quot; diretamente'),
])
