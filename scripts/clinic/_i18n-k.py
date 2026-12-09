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

patch('src/app/dashboard/sessions/access/page.tsx', [
    ('toast.error("Failed to load sessions")', 'toast.error("Falha ao carregar as sessões")'),
    ('toast.error("You don\'t have permission to manage this session\'s access")', 'toast.error("Você não tem permissão para gerenciar o acesso desta sessão")'),
    ('toast.error("Failed to load access list")', 'toast.error("Falha ao carregar a lista de acessos")'),
    ('toast.success(data.message || "Access granted successfully")', 'toast.success(data.message || "Acesso concedido com sucesso")'),
    ('toast.error(data.message || "Failed to grant access")', 'toast.error(data.message || "Falha ao conceder acesso")'),
    ('toast.error("Failed to grant access")', 'toast.error("Falha ao conceder acesso")'),
    ('toast.success("Access revoked successfully")', 'toast.success("Acesso revogado com sucesso")'),
    ('toast.error(data.message || "Failed to revoke access")', 'toast.error(data.message || "Falha ao revogar acesso")'),
    ('toast.error("Failed to revoke access")', 'toast.error("Falha ao revogar acesso")'),
    ('toast.error(data.message || "Failed to update handling permission")', 'toast.error(data.message || "Falha ao atualizar a permissão de atendimento")'),
    ('toast.success(entry.canHandle ? "Handling permission disabled" : "Handling permission enabled")', 'toast.success(entry.canHandle ? "Permissão de atendimento desativada" : "Permissão de atendimento ativada")'),
    ('toast.error("Failed to update handling permission")', 'toast.error("Falha ao atualizar a permissão de atendimento")'),
    ('<Lock className="h-5 w-5 sm:h-6 sm:w-6" /> Session Access', '<Lock className="h-5 w-5 sm:h-6 sm:w-6" /> Acesso às sessões'),
    ('Share your WhatsApp sessions with other users', 'Compartilhe suas sessões do WhatsApp com outros usuários'),
    ('<CardTitle className="text-base">Select Session</CardTitle>', '<CardTitle className="text-base">Selecionar sessão</CardTitle>'),
    ('Choose a session you own to manage its shared access', 'Escolha uma sessão sua para gerenciar o acesso compartilhado'),
    ('You don&apos;t have any sessions. Create a session first.', 'Você não tem nenhuma sessão. Crie uma sessão primeiro.'),
    ('placeholder="Select a session"', 'placeholder="Selecionar sessão"'),
    ('placeholder="user@example.com"', 'placeholder="usuario@exemplo.com"'),
    ('<UserPlus className="h-4 w-4" /> Grant Access', '<UserPlus className="h-4 w-4" /> Conceder acesso'),
    ('Enter the email address of the user you want to give access to', 'Digite o endereço de e-mail do usuário ao qual deseja dar acesso'),
    ('<Label htmlFor="email" className="sr-only">Email</Label>', '<Label htmlFor="email" className="sr-only">E-mail</Label>'),
    ('Can handle assigned conversations', 'Pode atender conversas atribuídas'),
    ('<><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Granting...</>', '<><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Concedendo...</>'),
    ('<><UserPlus className="h-4 w-4 mr-2" /> Grant Access</>', '<><UserPlus className="h-4 w-4 mr-2" /> Conceder acesso</>'),
    ('<Users className="h-4 w-4" /> Users with Access', '<Users className="h-4 w-4" /> Usuários com acesso'),
    ('{entry.user.name || "User"}', '{entry.user.name || "Usuário"}'),
    ('<Badge variant="outline">{entry.canHandle ? "Handler" : "Read only"}</Badge>', '<Badge variant="outline">{entry.canHandle ? "Atendente" : "Somente leitura"}</Badge>'),
    ('{updatingUserId === entry.user.id ? "Updating…" : entry.canHandle ? "Disable handling" : "Enable handling"}', '{updatingUserId === entry.user.id ? "Atualizando…" : entry.canHandle ? "Desativar atendimento" : "Ativar atendimento"}'),
    ('title="Revoke access"', 'title="Revogar acesso"'),
    ('<AlertDialogTitle>Revoke Access?</AlertDialogTitle>', '<AlertDialogTitle>Revogar acesso?</AlertDialogTitle>'),
    ('Are you sure you want to revoke access for{" "}\n                            <strong>{revokeTarget?.user.name || revokeTarget?.user.email}</strong>?\n                            They will no longer be able to view or use this session.\n                            This action can be undone by granting access again.', 'Tem certeza de que deseja revogar o acesso de{" "}\n                            <strong>{revokeTarget?.user.name || revokeTarget?.user.email}</strong>?\n                            Essa pessoa não poderá mais visualizar ou usar esta sessão.\n                            Esta ação pode ser desfeita concedendo o acesso novamente.'),
    ('<AlertDialogCancel>Cancel</AlertDialogCancel>', '<AlertDialogCancel>Cancelar</AlertDialogCancel>'),
    ('>Revoke Access\n', '>Revogar acesso\n'),
])
