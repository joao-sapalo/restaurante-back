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

## Scripts
| Comando | Para quê |
|---|---|
| `pnpm dev` | desenvolvimento com recarregamento (tsx) |
| `pnpm build` / `pnpm start` | compilar para `dist/` e correr em produção |
| `pnpm typecheck` | verificação de tipos |
| `pnpm test` | testes unitários e de integração. O de RLS precisa da base; sem ela é ignorado. |
| `pnpm db:deploy` | aplica as migrações em produção, sem criar novas |
| `pnpm db:studio` | explorar os dados |

## Variáveis de ambiente
| Variável | Obrigatória | Descrição |
|---|---|---|
| `APP_DATABASE_URL` | sim | ligação da API (papel `mesaviva_app`, sujeito a RLS) |
| `DATABASE_URL` | migrações/seed | ligação do dono da base (`mesaviva_owner`) |
| `SHADOW_DATABASE_URL` | só em dev | base auxiliar do `prisma migrate dev` |
| `JWT_SECRET` | sim | assinatura das sessões da equipa, mínimo 32 caracteres |
| `PORT` | não | porta HTTP (3001 por omissão) |
| `PUBLIC_API_URL` | produção | endereço público da API, usado nos links da média |
| `CORS_ORIGINS` | produção | domínios dos frontends, separados por vírgulas |
| `NODE_ENV` | produção | `production` torna o `CORS_ORIGINS` obrigatório |

## Deploy
- **Servidor:** Node 22+ e pnpm 9. Em cada versão: `pnpm install --frozen-lockfile`, `pnpm db:generate`, `pnpm build`, `pnpm db:deploy` e `pnpm start` (corre `node dist/main.js`). Use um gestor de processos (por exemplo PM2 ou systemd) para manter a API ligada.
- **Migrações:** `pnpm db:deploy` corre antes de arrancar a nova versão, com o `DATABASE_URL` do papel dono.
- **CORS:** em produção, `CORS_ORIGINS` tem de listar os domínios onde o menu, o POS e o KDS estão publicados.
- **Média:** fica em `uploads/`, no disco do servidor. Em produção use um volume persistente até existir armazenamento na nuvem (está no plano).
- **CI** (`.github/workflows/ci.yml`): instala, verifica tipos, compila, cria uma base Postgres real, aplica as migrações, corre o seed e corre os testes, incluindo o de isolamento entre restaurantes.

## Regras do projecto
- Valores monetários em cêntimos de Kz; IVA de 14% incluído no preço.
- Fuso horário: Angola (UTC+1, sem hora de Verão).
- Cada query passa por `withTenant`, que define `app.tenant_id` para o RLS. Nunca use o papel dono na API.
- Os construtores dos serviços NestJS usam `@Inject` explícito: o tsx não emite metadados de decorators.
