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

patch('src/app/dashboard/system-monitor/page.tsx', [
    ('toast.error(result.message || "Failed to fetch metrics")', 'toast.error(result.message || "Falha ao buscar métricas")'),
    ('>Access Denied</h2>', '>Acesso negado</h2>'),
    ('Only Super Admins can view system resources.', 'Apenas Superadministradores podem visualizar os recursos do sistema.'),
    ('System Monitor <Badge className="ml-2" variant="outline">Live</Badge>', 'Monitor do sistema <Badge className="ml-2" variant="outline">Ao vivo</Badge>'),
    ('Real-time OS and Node process metrics.', 'Métricas em tempo real do SO e do processo Node.'),
    ('<span>Uptime: {formatUptime(data.os.uptime)}</span>', '<span>Tempo de atividade: {formatUptime(data.os.uptime)}</span>'),
    ('>CPU Load</CardTitle>', '>Carga de CPU</CardTitle>'),
    ('{data.cpu.cores.length} Cores Average', 'Média de {data.cpu.cores.length} núcleos'),
    ('>System RAM</CardTitle>', '>RAM do sistema</CardTitle>'),
    ('>Node.js Process</CardTitle>', '>Processo Node.js</CardTitle>'),
    ('Uptime: {formatUptime(data.process.uptime)} ΓÇö Heap: {formatBytes(data.process.heapUsed)}', 'Tempo de atividade: {formatUptime(data.process.uptime)} — Heap: {formatBytes(data.process.heapUsed)}'),
    ('>Network Traffic</CardTitle>', '>Tráfego de rede</CardTitle>'),
    ('Iface: {data.network[0]?.iface || \'Unknown\'} (Active)', 'Interface: {data.network[0]?.iface || \'Desconhecida\'} (Ativa)'),
    ('>CPU Cores Breakdown</CardTitle>', '>Detalhamento por núcleo de CPU</CardTitle>'),
    ('Individual load percentage for each logical core.', 'Percentual de carga individual de cada núcleo lógico.'),
    ('>Core {i}</p>', '>Núcleo {i}</p>'),
    ('>Storage Volumes</CardTitle>', '>Volumes de armazenamento</CardTitle>'),
    ('Mounted filesystems and current space usage.', 'Sistemas de arquivos montados e uso atual de espaço.'),
])

patch('src/app/dashboard/sticker/page.tsx', [
    ('toast.error("Please fill all fields")', 'toast.error("Preencha todos os campos")'),
    ('toast.success("Sticker sent!")', 'toast.success("Figurinha enviada!")'),
    ('toast.error(err.error || "Failed to send sticker")', 'toast.error(err.error || "Falha ao enviar a figurinha")'),
    ('toast.error("Error sending sticker")', 'toast.error("Erro ao enviar a figurinha")'),
    ('<CardTitle>Create Configuration</CardTitle>', '<CardTitle>Criar configuração</CardTitle>'),
    ('<CardDescription>Upload an image and configure sticker meta.</CardDescription>', '<CardDescription>Envie uma imagem e configure os metadados da figurinha.</CardDescription>'),
    ('<Label>Target Number</Label>', '<Label>Número de destino</Label>'),
    ('<Label>Image File</Label>', '<Label>Arquivo de imagem</Label>'),
    ('{showAdvanced ? "Hide Advanced Options" : "Show Advanced Options"}', '{showAdvanced ? "Ocultar opções avançadas" : "Mostrar opções avançadas"}'),
    ('<Label>Pack Name</Label>', '<Label>Nome do pacote</Label>'),
    ('<Label>Author</Label>', '<Label>Autor</Label>'),
    ('<Label>Quality (1-100)</Label>', '<Label>Qualidade (1-100)</Label>'),
    ('<Label>Type</Label>', '<Label>Tipo</Label>'),
    ('<option value="full">Full</option>', '<option value="full">Completa</option>'),
    ('<option value="crop">Crop</option>', '<option value="crop">Recorte</option>'),
    ('<option value="circle">Circle</option>', '<option value="circle">Círculo</option>'),
    ('<CardTitle>Preview</CardTitle>', '<CardTitle>Pré-visualização</CardTitle>'),
    ('<CardDescription>This is how your image looks.</CardDescription>', '<CardDescription>Assim fica sua imagem.</CardDescription>'),
    ('<p>No image selected</p>', '<p>Nenhuma imagem selecionada</p>'),
])
