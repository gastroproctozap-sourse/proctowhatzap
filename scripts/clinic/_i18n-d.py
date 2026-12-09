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

patch('src/app/dashboard/profile/page.tsx', [
    ('toast.error(data.message || "Failed to load profile")', 'toast.error(data.message || "Falha ao carregar o perfil")'),
    ('toast.error("An error occurred while fetching profile")', 'toast.error("Ocorreu um erro ao buscar o perfil")'),
    ('toast.success("Profile name updated successfully")', 'toast.success("Nome do perfil atualizado com sucesso")'),
    ('toast.error(data.message || "Failed to update profile name")', 'toast.error(data.message || "Falha ao atualizar o nome do perfil")'),
    ('toast.error("Error updating profile name")', 'toast.error("Erro ao atualizar o nome do perfil")'),
    ('toast.success("About/Status updated successfully")', 'toast.success("Sobre/status atualizado com sucesso")'),
    ('toast.error(data.message || "Failed to update status")', 'toast.error(data.message || "Falha ao atualizar o status")'),
    ('toast.error("Error updating status")', 'toast.error("Erro ao atualizar o status")'),
    ('toast.success("Profile picture updated")', 'toast.success("Foto de perfil atualizada")'),
    ('toast.error(data.message || "Failed to upload picture")', 'toast.error(data.message || "Falha ao enviar a foto")'),
    ('toast.error("Error uploading picture")', 'toast.error("Erro ao enviar a foto")'),
    ('toast.success("Profile picture removed")', 'toast.success("Foto de perfil removida")'),
    ('toast.error(data.message || "Failed to remove picture")', 'toast.error(data.message || "Falha ao remover a foto")'),
    ('toast.error("Error removing picture")', 'toast.error("Erro ao remover a foto")'),
    ('>WhatsApp Profile</h1>', '>Perfil do WhatsApp</h1>'),
    ('Manage your WhatsApp account presence directly from the dashboard.', 'Gerencie a presença da sua conta do WhatsApp diretamente pelo painel.'),
    ('<CardTitle>Profile Picture</CardTitle>', '<CardTitle>Foto de perfil</CardTitle>'),
    ('alt="Profile Picture"', 'alt="Foto de perfil"'),
    ('Change Photo', 'Alterar foto'),
    ('Remove Photo', 'Remover foto'),
    ('<CardTitle>Profile Info</CardTitle>', '<CardTitle>Informações do perfil</CardTitle>'),
    ('<CardDescription>Update your WhatsApp identity and about section.</CardDescription>', '<CardDescription>Atualize sua identidade do WhatsApp e a seção "Sobre".</CardDescription>'),
    ('<Label>WhatsApp Name (Pushname)</Label>', '<Label>Nome do WhatsApp (pushname)</Label>'),
    ('placeholder="Enter profile name"', 'placeholder="Digite o nome do perfil"'),
    (': "Save"}', ': "Salvar"}'),
    ('This is the name visible to your contacts.', 'Este é o nome visível para seus contatos.'),
    ('<Label>About</Label>', '<Label>Sobre</Label>'),
    ('placeholder="Available"', 'placeholder="Disponível"'),
    ('Update About', 'Atualizar sobre'),
    ('Update your WhatsApp \'About\' section.', 'Atualize sua seção "Sobre" do WhatsApp.'),
])
