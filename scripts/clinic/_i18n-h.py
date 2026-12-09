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

patch('src/app/dashboard/broadcast/page.tsx', [
    ('toast.success(`Broadcast complete! ${data.sent} sent.`)', 'toast.success(`Transmissão concluída! ${data.sent} enviada(s).`)'),
    ('toast.warning(`Broadcast complete. ${data.sent} sent, ${data.failed} failed.`)', 'toast.warning(`Transmissão concluída. ${data.sent} enviada(s), ${data.failed} falhou(aram).`)'),
    ('toast.error("No active session found")', 'toast.error("Nenhuma sessão ativa encontrada")'),
    ('toast.error("Message cannot be empty")', 'toast.error("A mensagem não pode estar vazia")'),
    ('toast.error("No recipients specified")', 'toast.error("Nenhum destinatário informado")'),
    ('toast.info(`Broadcast started for ${recipients.length} recipients...`)', 'toast.info(`Transmissão iniciada para ${recipients.length} destinatários...`)'),
    ('toast.error(data.message || "Failed to start broadcast")', 'toast.error(data.message || "Falha ao iniciar a transmissão")'),
    ('toast.error("Error sending broadcast")', 'toast.error("Erro ao enviar a transmissão")'),
    ('label: "New Broadcast"', 'label: "Nova transmissão"'),
    ('label: "History"', 'label: "Histórico"'),
    ('>Broadcast / Blast</h2>', '>Transmissão em massa</h2>'),
    ('Send bulk messages to multiple recipients at once.', 'Envie mensagens em massa para vários destinatários de uma vez.'),
    ('<CardTitle>Recipients</CardTitle>', '<CardTitle>Destinatários</CardTitle>'),
    ('<CardDescription>Enter phone numbers separated by comma or new line.</CardDescription>', '<CardDescription>Digite os números de telefone separados por vírgula ou nova linha.</CardDescription>'),
    ('<Label>Target Numbers (e.g., 628123456789)</Label>', '<Label>Números de destino (ex.: 628123456789)</Label>'),
    ('placeholder={"628123456789\\n628987654321"}', 'placeholder={"628123456789\\n628987654321"}'),
    ('<CardTitle>Message Content</CardTitle>', '<CardTitle>Conteúdo da mensagem</CardTitle>'),
    ('<Label>Message</Label>', '<Label>Mensagem</Label>'),
    ('placeholder="Type your message here..."', 'placeholder="Digite sua mensagem aqui..."'),
    ('<Label>Delay: {(delay[0] / 1000).toFixed(1)}s</Label>', '<Label>Atraso: {(delay[0] / 1000).toFixed(1)}s</Label>'),
    ('Delay antar pesan (+ random).', 'Atraso entre mensagens (+ aleatório).'),
    ('{loading ? "Broadcasting..." : "Start Broadcast"}', '{loading ? "Transmitindo..." : "Iniciar transmissão"}'),
    ('<><Radio className="h-5 w-5 text-blue-500 animate-pulse" /><span>Broadcast In Progress</span></>', '<><Radio className="h-5 w-5 text-blue-500 animate-pulse" /><span>Transmissão em andamento</span></>'),
    ('<><CheckCircle2 className="h-5 w-5 text-green-500" /><span>Broadcast Completed</span></>', '<><CheckCircle2 className="h-5 w-5 text-green-500" /><span>Transmissão concluída</span></>'),
    ('<><AlertTriangle className="h-5 w-5 text-yellow-500" /><span>Broadcast Completed with Errors</span></>', '<><AlertTriangle className="h-5 w-5 text-yellow-500" /><span>Transmissão concluída com erros</span></>'),
    ('<span className="text-muted-foreground">Progress</span>', '<span className="text-muted-foreground">Progresso</span>'),
    ('<CheckCircle2 className="h-3 w-3" /> Sent', '<CheckCircle2 className="h-3 w-3" /> Enviadas'),
    ('<XCircle className="h-3 w-3" /> Failed', '<XCircle className="h-3 w-3" /> Falharam'),
    ('<Clock className="h-3 w-3" /> Pending', '<Clock className="h-3 w-3" /> Pendentes'),
    ('<span className="text-muted-foreground">Now sending:</span>', '<span className="text-muted-foreground">Enviando agora:</span>'),
    ('<XCircle className="h-4 w-4" /> Failed ({broadcastProgress.errors.length})', '<XCircle className="h-4 w-4" /> Falharam ({broadcastProgress.errors.length})'),
    ('History of sent broadcasts, stored permanently.', 'Histórico de transmissões enviadas, armazenado permanentemente.'),
    ('Belum ada broadcast.', 'Nenhuma transmissão ainda.'),
    ('<Eye className="h-4 w-4 mr-1" /> Detail', '<Eye className="h-4 w-4 mr-1" /> Detalhes'),
    ('>Broadcast Detail\n', '>Detalhes da transmissão\n'),
    ('<div className="text-xs text-muted-foreground">Sent</div>', '<div className="text-xs text-muted-foreground">Enviadas</div>'),
    ('<div className="text-xs text-muted-foreground">Failed</div>', '<div className="text-xs text-muted-foreground">Falharam</div>'),
    ('<div className="text-xs text-muted-foreground">Total</div>', '<div className="text-xs text-muted-foreground">Total</div>'),
    ('<p className="text-xs text-muted-foreground mb-1">Message:</p>', '<p className="text-xs text-muted-foreground mb-1">Mensagem:</p>'),
    ('<span>Started: {formatTime(selectedLog.startedAt)}</span>', '<span>Iniciada: {formatTime(selectedLog.startedAt)}</span>'),
    ('<span>Completed: {formatTime(selectedLog.completedAt)}</span>', '<span>Concluída: {formatTime(selectedLog.completedAt)}</span>'),
    ('<h4 className="text-sm font-semibold mb-2">Recipients ({selectedLog.recipients.length})</h4>', '<h4 className="text-sm font-semibold mb-2">Destinatários ({selectedLog.recipients.length})</h4>'),
])
