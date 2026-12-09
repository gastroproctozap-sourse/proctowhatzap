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

patch('src/app/dashboard/media/page.tsx', [
    ('if (file.fromMe) return "Me (Sent)";', 'if (file.fromMe) return "Eu (enviado)";'),
    ('return "Unknown";', 'return "Desconhecido";'),
    ('toast.error("Failed to load media files")', 'toast.error("Falha ao carregar os arquivos de mídia")'),
    ('toast.success(`Deleted ${data?.deleted || 0} file(s)`)', 'toast.success(`${data?.deleted || 0} arquivo(s) excluído(s)`)'),
    ('toast.warning(`Failed to delete ${data.failed} file(s)`)', 'toast.warning(`Falha ao excluir ${data.failed} arquivo(s)`)'),
    ('toast.error("Failed to delete files")', 'toast.error("Falha ao excluir os arquivos")'),
    ('<h1 className="text-xl font-bold text-foreground">Media Manager</h1>', '<h1 className="text-xl font-bold text-foreground">Gerenciador de mídia</h1>'),
    ('<p className="text-sm text-muted-foreground mt-0.5">Manage downloaded media files</p>', '<p className="text-sm text-muted-foreground mt-0.5">Gerencie os arquivos de mídia baixados</p>'),
    ('<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh', '<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Atualizar'),
    ('label: "Total Size"', 'label: "Tamanho total"'),
    ('label: "Total Files"', 'label: "Total de arquivos"'),
    ('label: "Images"', 'label: "Imagens"'),
    ('label: "Other"', 'label: "Outros"'),
    ('placeholder="Search by filename, session, user, or sender..."', 'placeholder="Buscar por nome de arquivo, sessão, usuário ou remetente..."'),
    ('{searchQuery || filterType !== "all" ? "No media files match your filters" : "No media files downloaded yet"}', '{searchQuery || filterType !== "all" ? "Nenhum arquivo de mídia corresponde aos filtros" : "Nenhum arquivo de mídia baixado ainda"}'),
    ('<span>{selected.size} selected</span>', '<span>{selected.size} selecionado(s)</span>'),
    ('{deleting ? "Deleting..." : "Delete"}', '{deleting ? "Excluindo..." : "Excluir"}'),
    ('<X className="h-3.5 w-3.5 mr-1" /> Clear', '<X className="h-3.5 w-3.5 mr-1" /> Limpar'),
    ('<p className="text-[10px] text-muted-foreground text-left">User Account</p>', '<p className="text-[10px] text-muted-foreground text-left">Conta de usuário</p>'),
    ('<span>{userGroup.sessions.length} Session{userGroup.sessions.length !== 1 ? "s" : ""}</span>', '<span>{userGroup.sessions.length} {userGroup.sessions.length === 1 ? "sessão" : "sessões"}</span>'),
    ('<span>{userFileCount} Media</span>', '<span>{userFileCount} {userFileCount === 1 ? "mídia" : "mídias"}</span>'),
    ('title={allSelected ? "Deselect All" : "Select All"}', 'title={allSelected ? "Desmarcar todos" : "Selecionar todos"}'),
    ('<AlertDialogTitle>Delete {selected.size} file(s)?</AlertDialogTitle>', '<AlertDialogTitle>Excluir {selected.size} arquivo(s)?</AlertDialogTitle>'),
    ('This action cannot be undone. The selected files will be permanently removed from the server.', 'Esta ação não pode ser desfeita. Os arquivos selecionados serão removidos permanentemente do servidor.'),
    ('<AlertDialogCancel>Cancel</AlertDialogCancel>', '<AlertDialogCancel>Cancelar</AlertDialogCancel>'),
    ('>Delete</AlertDialogAction>', '>Excluir</AlertDialogAction>'),
    ('{["all", "image", "video", "audio", "document"].map((t) => (\n                        <Button key={t} variant={filterType === t ? "default" : "outline"} size="sm" className="h-9 text-xs capitalize px-3" onClick={() => setFilterType(t)}>{t}</Button>\n                    ))}', '{[{ v: "all", l: "Todos" }, { v: "image", l: "Imagens" }, { v: "video", l: "Vídeos" }, { v: "audio", l: "Áudios" }, { v: "document", l: "Documentos" }].map((t) => (\n                        <Button key={t.v} variant={filterType === t.v ? "default" : "outline"} size="sm" className="h-9 text-xs px-3" onClick={() => setFilterType(t.v)}>{t.l}</Button>\n                    ))}'),
])
