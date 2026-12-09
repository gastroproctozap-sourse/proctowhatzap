# INSTRUÇÃO: REINICIAR SERVIDOR

## PROBLEMA
As correções foram aplicadas aos arquivos, mas o servidor ainda está rodando o código antigo em memória. Os erros `CONTROLLED_TEST_MODE:whatsapp-instance-access` continuam porque o Next.js cacheou o código antigo.

## SOLUÇÃO
Reiniciar o servidor para carregar as correções:

### Se estiver rodando com npm run dev:
1. No terminal onde o servidor está rodando, pressione `Ctrl+C` para parar
2. Execute novamente:
   ```bash
   npm run dev
   ```

### Se estiver rodando com PM2:
```bash
pm2 restart wa-akg
```

Ou se o nome do processo for diferente:
```bash
pm2 list
pm2 restart <nome-do-processo>
```

### Se estiver rodando em outro terminal:
- Feche o terminal ou encerre o processo
- Execute `npm run dev` novamente

## VERIFICAÇÃO
Após reiniciar:
1. Acesse http://localhost:3000/dashboard
2. Tente acessar a sessão `fh8uql`
3. Os erros `CONTROLLED_TEST_MODE` devem desaparecer
4. As rotas `/api/sessions/fh8uql` e `/api/system/monitor/fh8uql` devem funcionar

## SE O ERRO PERSISTIR
Após reiniciar, se o erro ainda ocorrer:
1. Verifique se as correções foram salvas nos arquivos:
   - `src/lib/runtime-mode.ts` (linha 29-35)
   - `src/modules/whatsapp/manager.ts` (linha 166-170)
2. Verifique se não há outros processos node rodando
3. Limpe o cache do Next.js:
   ```bash
   rm -rf .next
   npm run dev
   ```
