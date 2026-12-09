import io

p = 'src/app/error/page.tsx'
s = io.open(p, encoding='utf-8').read()
pairs = [
    ("subtitle: 'Permintaan Tidak Valid',", "subtitle: 'Requisição inválida',"),
    ("description: 'Server tidak dapat memproses permintaan Anda karena format yang tidak valid.',", "description: 'O servidor não conseguiu processar sua requisição por causa de um formato inválido.',"),
    ("subtitle: 'Akses Ditolak',", "subtitle: 'Acesso negado',"),
    ("description: 'Anda harus masuk (login) terlebih dahulu untuk mengakses halaman ini.',", "description: 'Você precisa entrar (fazer login) antes de acessar esta página.',"),
    ("subtitle: 'Akses Terlarang',", "subtitle: 'Acesso proibido',"),
    ("description: 'Anda tidak memiliki izin yang cukup untuk mengakses halaman atau sumber daya ini.',", "description: 'Você não tem permissão suficiente para acessar esta página ou recurso.',"),
    ("subtitle: 'Terlalu Banyak Permintaan',", "subtitle: 'Muitas requisições',"),
    ("description: 'Batas permintaan terlampaui. Harap tunggu beberapa saat sebelum mencoba lagi.',", "description: 'O limite de requisições foi excedido. Aguarde alguns instantes antes de tentar novamente.',"),
    ("subtitle: 'Kesalahan Server',", "subtitle: 'Erro do servidor',"),
    ("description: 'Terjadi kesalahan tak terduga pada server saat memproses permintaan Anda.',", "description: 'Ocorreu um erro inesperado no servidor ao processar sua requisição.',"),
    ("subtitle: 'Terjadi Kesalahan',", "subtitle: 'Ocorreu um erro',"),
    ("description: customMessage || 'Terjadi kesalahan atau kendala tak terduga pada aplikasi.',", "description: customMessage || 'Ocorreu um erro ou problema inesperado no aplicativo.',"),
    ('<span>Kembali</span>', '<span>Voltar</span>'),
    ('<span>Beranda</span>', '<span>Página inicial</span>'),
]
miss = []
for a, b in pairs:
    if a not in s:
        miss.append(a)
        continue
    s = s.replace(a, b)
io.open(p, 'w', encoding='utf-8').write(s)
print('error done', miss)

p = 'src/app/dashboard/inbox/page.tsx'
s = io.open(p, encoding='utf-8').read()
pairs = [
    ('toast.success("Notification deleted")', 'toast.success("Notificação excluída")'),
    ('toast.error("Failed to delete")', 'toast.error("Falha ao excluir")'),
    ('                        Inbox\n', '                        Caixa de entrada\n'),
    ('`${unreadCount} unread notification${unreadCount !== 1 ? "s" : ""}`', '`${unreadCount} ${unreadCount === 1 ? "notificação não lida" : "notificações não lidas"}`'),
    (': "All caught up!"}', ': "Tudo em dia!"}'),
    ('/> Back\n', '/> Voltar\n'),
    ('{f === "all" ? "All" : f === "unread" ? "Unread" : "Read"}', '{f === "all" ? "Todas" : f === "unread" ? "Não lidas" : "Lidas"}'),
    ('Mark all read', 'Marcar todas como lidas'),
    ('>No notifications</h3>', '>Nenhuma notificação</h3>'),
    ("\"No notifications yet. We'll notify you when something arrives.\"", '"Nenhuma notificação ainda. Avisaremos você quando algo chegar."'),
    ('"No unread notifications. Good job!"', '"Nenhuma notificação não lida. Bom trabalho!"'),
    ('"No read notifications."', '"Nenhuma notificação lida."'),
    ('> Click to view', '> Clicar para ver'),
    ('title="Mark as read"', 'title="Marcar como lida"'),
    ('title="Delete"', 'title="Excluir"'),
]
miss = []
for a, b in pairs:
    if a not in s:
        miss.append(a)
        continue
    s = s.replace(a, b)
io.open(p, 'w', encoding='utf-8').write(s)
print('inbox done', miss)
