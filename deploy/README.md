# Deploy do ABT Restaurante (cPanel com Node)

Produção desde 17/12/2026, num alojamento cPanel com CloudLinux ("Setup Node.js App", Passenger) e PostgreSQL 13.
Entra-se por SSH com chave (sem palavra-passe): `ssh africabuildstech@135.181.34.42`.

## Endereços
| Serviço | Endereço | Pasta no servidor | Arranque |
|---|---|---|---|
| API | https://api-restaurante.africabuildstech.ao | `~/restaurante/api` | `dist/main.js` |
| Menu (QR das mesas) | https://menu.africabuildstech.ao | `~/restaurante/menu` | `app.js` |
| Caixa / gestão (POS) | https://caixa-restaurante.africabuildstech.ao | `~/restaurante/pos` | `app.js` |
| Cozinha (KDS) | https://cozinha-restaurante.africabuildstech.ao | `~/restaurante/kds` | `app.js` |

Todas usam Node 22.24 em modo produção. Os subdomínios e o HTTPS (AutoSSL) são do cPanel.

## Base de dados
- Base `africabuildstech_restaurante` (criada no cPanel).
- **Dono:** `africabuildstech_rest_owner`, no `DATABASE_URL`. Corre as migrações e o seed.
- **API:** `africabuildstech_rest_app`, no `APP_DATABASE_URL`. Não é dono das tabelas, por isso o RLS aplica-se.
- As migrações só dão permissões a um papel chamado `mesaviva_app`. Depois de cada migração é preciso correr:
  ```
  node deploy/permissoes-app.mjs africabuildstech_rest_app | psql "$DATABASE_URL" -v ON_ERROR_STOP=1
  ```
- **CloudLinux limita o número de processos.** O motor do Prisma rebenta ("timer has gone away") se abrir uma linha por núcleo. Por isso:
  - o `.env` da API tem `TOKIO_WORKER_THREADS=2`;
  - os comandos do Prisma correm com essa variável.

## Variáveis de ambiente
- **API:** ficheiro `~/restaurante/api/.env` (permissões 600, nunca no git). Chaves: `NODE_ENV=production`, `DATABASE_URL`, `APP_DATABASE_URL`, `JWT_SECRET`, `PUBLIC_API_URL`, `CORS_ORIGINS` (menu, restaurante, caixa e cozinha), `TRUST_PROXY=1`, `SUPERADMIN_*` e `TOKIO_WORKER_THREADS=2`.
- **Apps web:** os endereços entram na compilação (`NEXT_PUBLIC_*`) através de `scripts/build-cpanel.mjs` do frontend. Não há `.env` no servidor.
- **O menu encontra o restaurante pelo endereço:** o restaurante `abt-restaurante` tem `domain = menu.africabuildstech.ao`. Os QR das mesas apontam para lá.

## Contas
- **Administrador geral:** é o do `.env` da API, entregue à parte.
- **Equipa:** gerente, caixa e garçon foram criados pelo seed de produção (`SEED_ACCOUNTS_FILE`, um JSON com `menuHost`, `kitchenCode` e `staff`). O ficheiro é apagado do servidor logo a seguir.
- **Cópia local:** `deploy/producao.local/`, fora do git.
- **Contas de teste:** com `NODE_ENV=production`, o seed recusa-se a correr sem esse ficheiro. Por isso as contas de teste nunca entram em produção.

## Publicar uma versão nova
**API** (no computador, na pasta `backend/`):
```
git ls-files -co --exclude-standard | grep -v '^deploy/producao.local' > /tmp/api-files.txt
tar -czf /tmp/api.tgz -T /tmp/api-files.txt
scp /tmp/api.tgz africabuildstech@135.181.34.42:~/tmp-api.tgz
ssh africabuildstech@135.181.34.42
  source ~/nodevenv/restaurante/api/22/bin/activate && cd ~/restaurante/api
  tar -xzf ~/tmp-api.tgz && rm ~/tmp-api.tgz
  NODE_ENV=development CI=1 pnpm install --frozen-lockfile --prod=false
  pnpm db:generate && pnpm build
  TOKIO_WORKER_THREADS=2 pnpm db:deploy
  node deploy/permissoes-app.mjs africabuildstech_rest_app | psql "$(grep ^DATABASE_URL= .env | cut -d= -f2-)" -v ON_ERROR_STOP=1
  touch tmp/restart.txt
```

**Menu, caixa e cozinha:** compila-se no computador, porque no servidor a instalação do frontend é morta por falta de memória.
1. O Windows não cria as ligações simbólicas da versão autónoma do Next. Por isso, faça uma cópia do frontend fora do OneDrive com dependências "planas":
   ```
   pnpm install --frozen-lockfile --config.node-linker=hoisted
   node scripts/build-cpanel.mjs --api https://api-restaurante.africabuildstech.ao --cozinha https://cozinha-restaurante.africabuildstech.ao
   ```
2. Em `.cpanel/<app>/`, apague `node_modules/@img/sharp-win32-x64`, porque é só para Windows.
3. Comprima e envie, e extraia em `~/restaurante/<app>` (menu, pos, kds).
4. Reinicie: `touch ~/restaurante/<app>/tmp/restart.txt` ou, no cPanel, **Setup Node.js App → Restart**.

## Cópias de segurança
Ainda não estão automatizadas. O mínimo é um cron no cPanel que todos os dias faça:
- `pg_dump` da base;
- `tar` de `~/restaurante/api/uploads`, que tem as fotos dos pratos.

Guarde também uma cópia fora do servidor.
