# MesaViva: backend (API)

API multi-tenant do MesaViva: **NestJS 10 + Prisma 6 + PostgreSQL** com Row-Level Security por restaurante.
Serve o menu do cliente, o POS, o ecrã da cozinha (KDS) e a gestão.

- **Frontend:** https://github.com/joao-sapalo/restaurantes. Os frontends falam com esta API só por HTTP, através de `NEXT_PUBLIC_API_URL`.
- **Documentação do produto e estado do projecto:** `docs/` e `situation.md`, no repositório do frontend.

## Estrutura
```
src/
  main.ts                 arranque (CORS, média estática, porta)
  app.module.ts           liga controladores, casos de uso e adaptadores
  modules/                um módulo por área de negócio (Clean Architecture)
    ordering/             pedidos: domain/ → application/ (casos de uso) → infrastructure/ → presentation/
    tabs/                 contas de mesa e pagamentos
    catalog/              menu, produtos, categorias e média
    kitchen/              KDS: emparelhamento e estados dos pedidos
    pos/                  consultas e endpoints do POS
    reports/              painel de gestão
    identity/             login da equipa por PIN (JWT HS256)
    tables/, tenancy/     mesas, QR e resolução do restaurante
  infrastructure/         Prisma (withTenant + RLS), armazenamento de média, eventos
  shared/                 portas e eventos de domínio partilhados
prisma/
  schema.prisma           modelo de dados
  migrations/             migrações SQL (incluem as políticas RLS)
  seed.ts                 restaurantes de demonstração, marcas, PINs de teste
  seed-history.ts         60 dias de histórico de demonstração (só no tenant "demo")
test/                     testes de integração (isolamento entre tenants)
infra/
  db/                     script de criação dos papéis da base (modelo)
  terraform/              infraestrutura (pool multi-tenant + silos dedicados)
```

## Arranque local
Requisitos: Node 22+, pnpm 9 (`corepack enable`) e PostgreSQL 16+ instalado na máquina.

1. **Base de dados (uma vez).** Copie `infra/db/setup-local.example.sql` para `infra/db/setup-local.sql`, troque as passwords e corra-o como superutilizador:
   ```
   psql -U postgres -f infra/db/setup-local.sql
   ```
   - `mesaviva_owner`: dono da base, corre as migrações e o seed.
   - `mesaviva_app`: usado pela API, **sem** SUPERUSER nem BYPASSRLS. É isto que faz o RLS aplicar-se.
2. **Configuração.** Copie `.env.example` para `.env` e preencha com as mesmas passwords.
3. **Instalar e preparar:**
   ```
   pnpm install
   pnpm db:migrate        # aplica o schema e as políticas RLS
   pnpm db:seed           # 2 restaurantes de demonstração
   pnpm db:seed:history   # opcional: histórico para o painel
   ```
4. **Correr:** `pnpm dev` arranca a API em http://localhost:3001.

**Credenciais de desenvolvimento**, geradas pelo seed e fora do git:
- `.staff-pins.local.json`: PINs da equipa. Na base só fica o hash (scrypt).
- `.qr-links.local.json`: link do QR de cada mesa. Os tokens são aleatórios; o gerente renova-os em `POST /admin/tables/:id/rotate-qr`.
- `.kitchen-codes.local.json`: códigos da cozinha. Na base só fica o hash (SHA-256).
- `.portal-accounts.local.json`: contas de teste do portal (`plataforma@mesaviva.local` e `revenda.brasa@mesaviva.local`) com as palavras-passe. Também criadas por `pnpm db:seed:brands`.

## Definições do restaurante (dono e gerente, no POS)
- `/admin/settings/restaurant`: dados, horário, pagamento por defeito e mensagem do talão (`GET`/`PUT`); logótipo em `POST|DELETE …/logo`. Fora do horário, `POST /tables/:token/orders` responde 400 (o menu continua visível). Horário em hora de Angola; sem horário = sempre aberto.
- `/admin/settings/staff`: equipa. Criar e `POST …/:id/pin` devolvem um PIN de 6 dígitos **uma só vez** (na base fica o scrypt). Bloquear (`PATCH {active:false}`) ou mudar a função termina a sessão da pessoa no pedido seguinte (o `StaffGuard` confirma na base, com 15 s de cache). O gerente não mexe no dono.
- **Taxa de serviço:** `serviceRate` (0 a 20%) em `/admin/settings/restaurant`. Em cada conta, `POST /pos/tabs/:id/service {apply}` liga ou desliga, só antes do primeiro pagamento. A taxa soma-se ao consumo (arredondada ao kwanza) em todos os totais.
- **Talão:** `GET /pos/tabs/:id/receipt` devolve os dados para imprimir (conta aberta = para conferir; fechada = talão do pagamento). Documento interno, não é factura AGT.
- `/admin/tables`: criar, editar (`PATCH`), posições da planta (`PUT /layout`), tirar da sala (`DELETE`: fica inactiva e o QR morre; recusado com conta aberta) e novo QR (`POST /:id/rotate-qr`).

## Stock (dono e gerente, no POS)
- Quantidades em milésimos da unidade (kg, L, un) e custos em cêntimos por unidade inteira. O custo médio é ponderado a cada entrada.
- `/admin/stock`:
  - `GET items` (com indicadores), `GET alerts`;
  - `POST items`, `PATCH items/:id` (arquivar com `{active:false}`);
  - `POST items/:id/entries`, `POST items/:id/losses`, `POST counts`;
  - `GET moves?kind&days`;
  - `GET recipes`, `PUT recipes/:dishId`, `PUT settings`.
- **`StockService`:** ouve o barramento de eventos e desconta as receitas.
  - Quando o pedido vai para a cozinha: `order_placed` ou passagem a `CONFIRMED`.
  - Uma só vez por pedido (`orders.stock_deducted_at`).
  - Recalcula `dishes.stock_out`: esgotado pelo stock, à parte do `available` manual.
- `stock_moves` é só de acrescentar: o papel da aplicação tem apenas `SELECT` e `INSERT`.

## Venda a vários restaurantes (portal do revendedor)
- **Quem é quem:** a **plataforma** (vocês) gere as 9 marcas e as contas; cada **revendedor** pertence a uma marca e só vê e gere os restaurantes dessa marca; cada **restaurante** é um tenant isolado pelo RLS.
- **Primeira conta da plataforma em produção:** `pnpm portal:user --email pessoa@empresa.ao --name "Nome"` (com `--brand slug` cria um revendedor). A palavra-passe temporária vai para `.portal-accounts.local.json`, não para o terminal. As contas seguintes criam-se no portal.
- **Criar um restaurante** (`POST /platform/tenants`) faz tudo numa transacção: restaurante com a marca do revendedor, conta do dono com PIN de 6 dígitos, código da cozinha, mesas com QR aleatórios e, se pedido, um menu de exemplo. O PIN e o código só aparecem nessa resposta; na base fica o hash.
- **Suspender** (`POST /platform/tenants/:id/suspend`) faz o menu, a caixa e a cozinha responderem 403; os dados ficam. `…/reactivate` desfaz.
- **Endereços:** com o domínio da marca definido (ex.: `marcax.ao`), o menu de cada restaurante fica em `{slug}.marcax.ao` (DNS `*.marcax.ao` para o servidor do menu). Um restaurante pode ter domínio próprio. O menu descobre o restaurante em `GET /resolve?host=…`. Sem domínio, os links usam `MENU_DEV_URL` e `?r={slug}` (só desenvolvimento).
- **Rotas:** `/platform/auth/*` (login, me, palavra-passe), `/platform/tenants` (lista, criar, ficha, editar, suspender, PIN do dono, código da cozinha, mais mesas), `/platform/brands`, `/platform/users` (só plataforma).

## Scripts
| Comando | Para quê |
|---|---|
| `pnpm dev` | desenvolvimento com recarregamento (tsx) |
| `pnpm build` / `pnpm start` | compilar para `dist/` e correr em produção |
| `pnpm typecheck` | verificação de tipos |
| `pnpm test` | testes unitários e de integração. O de RLS precisa da base; sem ela é ignorado. |
| `pnpm db:deploy` | aplica as migrações em produção, sem criar novas |
| `pnpm db:studio` | explorar os dados |
| `pnpm portal:user` | cria uma conta do portal (a primeira da plataforma, em produção) |

## Variáveis de ambiente
| Variável | Obrigatória | Descrição |
|---|---|---|
| `APP_DATABASE_URL` | sim | ligação da API (papel `mesaviva_app`, sujeito a RLS) |
| `DATABASE_URL` | migrações/seed | ligação do dono da base (`mesaviva_owner`) |
| `SHADOW_DATABASE_URL` | só em dev | base auxiliar do `prisma migrate dev` |
| `JWT_SECRET` | sim | assinatura das sessões da equipa, mínimo 32 caracteres |
| `PORT` | não | porta HTTP (3001 por omissão) |
| `PUBLIC_API_URL` | produção | endereço público da API, usado nos links da média |
| `CORS_ORIGINS` | produção | domínios fixos dos frontends (POS, KDS, portal), separados por vírgulas. Os endereços dos restaurantes (subdomínio da marca ou domínio próprio, em HTTPS) são aceites automaticamente |
| `PLATFORM_MENU_DOMAIN` | não | domínio genérico para restaurantes cuja marca ainda não tem domínio (ex.: `mesaviva.app` → `{slug}.mesaviva.app`) |
| `MENU_DEV_URL` | só em dev | endereço local do menu nos links dos QR (`http://localhost:3000`) |
| `NODE_ENV` | produção | `production` torna o `CORS_ORIGINS` obrigatório |

## Deploy
- **Servidor:** Node 22+ e pnpm 9. Em cada versão: `pnpm install --frozen-lockfile`, `pnpm db:generate`, `pnpm build`, `pnpm db:deploy` e `pnpm start` (corre `node dist/main.js`). Use um gestor de processos (por exemplo PM2 ou systemd) para manter a API ligada.
- **Migrações:** `pnpm db:deploy` corre antes de arrancar a nova versão, com o `DATABASE_URL` do papel dono.
- **CORS:** em produção, `CORS_ORIGINS` lista os domínios fixos do POS, do KDS e do portal. Os menus dos restaurantes não precisam de estar na lista.
- **Domínios das marcas:** para cada marca, um registo DNS `*.{domínio}` para o servidor do menu, com certificado HTTPS wildcard.
- **Média:** fica em `uploads/`, no disco do servidor. Em produção use um volume persistente até existir armazenamento na nuvem (está no plano).
- **CI** (`.github/workflows/ci.yml`): instala, verifica tipos, compila, cria uma base Postgres real, aplica as migrações, corre o seed e corre os testes, incluindo o de isolamento entre restaurantes.

## Regras do projecto
- Valores monetários em cêntimos de Kz; IVA de 14% incluído no preço.
- Fuso horário: Angola (UTC+1, sem hora de Verão).
- Cada query passa por `withTenant`, que define `app.tenant_id` para o RLS. Nunca use o papel dono na API.
- Os construtores dos serviços NestJS usam `@Inject` explícito: o tsx não emite metadados de decorators.
