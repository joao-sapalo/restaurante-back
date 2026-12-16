/**
 * Teste de integração contra o Postgres real (precisa de `pnpm db:deploy` + `pnpm db:seed`).
 * Cobre duas regras que dependem da base de dados:
 * - o cliente (QR) não consegue pedir um prato escondido do menu;
 * - uma conta sem consumo fecha-se sem pagamento, mas não se houver um pedido activo.
 * Cria uma mesa e um prato temporários e apaga-os no fim.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { PrismaMenu } from '../src/modules/catalog/infrastructure/prisma-menu';
import { PrismaTabRepository } from '../src/modules/tabs/infrastructure/prisma-tab.repository';
import { PlaceOrderUseCase } from '../src/modules/ordering/application/use-cases/place-order.use-case';
import { InMemoryOrderRepository } from '../src/modules/ordering/infrastructure/persistence/in-memory-order.repository';
import { PrismaTableReader } from '../src/modules/tables/prisma-table.reader';
import { newTableToken } from '../src/modules/tables/tables-admin.controller';

try {
  process.loadEnvFile('.env');
} catch {
  /* sem .env */
}
const hasDb = Boolean(process.env.APP_DATABASE_URL);

describe.skipIf(!hasDb)('Contas e pedidos (base real)', () => {
  let prisma: PrismaService;
  let tabs: PrismaTabRepository;
  let tenantId: string;
  let tableId: string;
  let hiddenDishId: string;
  const token = `teste-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaService();
    tabs = new PrismaTabRepository(prisma);
    tenantId = (await prisma.tenant.findUniqueOrThrow({ where: { slug: 'abt-restaurante' } })).id;
    await prisma.withTenant(tenantId, async (tx) => {
      const category = await tx.category.findFirstOrThrow();
      tableId = (await tx.diningTable.create({ data: { tenantId, label: 'Mesa de teste', token, number: 999 } })).id;
      hiddenDishId = (await tx.dish.create({ data: { tenantId, categoryId: category.id, name: 'Prato escondido (teste)', price: 100000, showInMenu: false } })).id;
    });
  });

  afterAll(async () => {
    if (prisma && tableId) {
      await prisma.withTenant(tenantId, async (tx) => {
        await tx.orderItem.deleteMany({ where: { order: { tableId } } });
        await tx.order.deleteMany({ where: { tableId } });
        await tx.tab.deleteMany({ where: { tableId } });
        await tx.diningTable.delete({ where: { id: tableId } });
        await tx.dish.delete({ where: { id: hiddenDishId } });
      });
    }
    await prisma?.$disconnect();
  });

  it('pelo QR, recusa um prato escondido do menu', async () => {
    const tables = {
      findByToken: async (_t: string, tk: string) => (tk === token ? { id: tableId, label: 'Mesa de teste' } : null),
      findById: async () => null,
    };
    const useCase = new PlaceOrderUseCase(new InMemoryOrderRepository(), new PrismaMenu(prisma), tables, tabs, { next: randomUUID }, { publish: async () => {} });
    await expect(
      useCase.execute({ tenantId, table: { token }, items: [{ dishId: hiddenDishId, quantity: 1 }], requiresConfirmation: true }),
    ).rejects.toThrow('indisponível');
  });

  it('fecha uma conta vazia sem pagamento', async () => {
    const { tabId } = await tabs.ensureOpenTab(tenantId, tableId);
    const tab = (await tabs.findById(tenantId, tabId))!;
    tab.closeEmpty();
    await tabs.closeEmpty(tab);
    const row = await prisma.withTenant(tenantId, (tx) => tx.tab.findUniqueOrThrow({ where: { id: tabId } }));
    expect(row.status).toBe('CLOSED');
    expect(row.closedAt).not.toBeNull();
  });

  it('não fecha sem pagamento uma conta com um pedido activo, mesmo a 0 Kz', async () => {
    const { tabId } = await tabs.ensureOpenTab(tenantId, tableId);
    await prisma.withTenant(tenantId, (tx) => tx.order.create({ data: { id: randomUUID(), tenantId, tableId, tabId, status: 'CONFIRMED', currency: 'AOA' } }));
    const tab = (await tabs.findById(tenantId, tabId))!;
    tab.closeEmpty(); // o total é 0, por isso a regra do domínio deixa passar...
    await expect(tabs.closeEmpty(tab)).rejects.toThrow('consumo'); // ...mas a base vê o pedido activo
    const row = await prisma.withTenant(tenantId, (tx) => tx.tab.findUniqueOrThrow({ where: { id: tabId } }));
    expect(row.status).toBe('OPEN');
  });

  it('nenhuma mesa usa tokens previsíveis, e renovar o token invalida o QR antigo', async () => {
    const tokens = await prisma.withTenant(tenantId, (tx) => tx.diningTable.findMany({ where: { id: { not: tableId } }, select: { token: true } }));
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((t) => /^[0-9a-f]{32}$/.test(t.token))).toBe(true);

    const reader = new PrismaTableReader(prisma);
    expect(await reader.findByToken(tenantId, token)).toMatchObject({ id: tableId });
    const fresh = newTableToken();
    await prisma.withTenant(tenantId, (tx) => tx.diningTable.update({ where: { id: tableId }, data: { token: fresh } }));
    expect(await reader.findByToken(tenantId, token)).toBeNull();
    expect(await reader.findByToken(tenantId, fresh)).toMatchObject({ id: tableId });
  });
});
