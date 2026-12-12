/**
 * Histórico de vendas de DEMONSTRAÇÃO (60 dias) para o painel de gestão ter o que mostrar.
 * Só corre no restaurante "demo" e nunca em produção. Apaga as contas fechadas anteriores desse restaurante.
 * Uso: pnpm --filter @mesaviva/api db:seed:history
 */
import { PrismaClient, type PaymentMethod } from '@prisma/client';
import { randomUUID } from 'node:crypto';

if (process.env.NODE_ENV === 'production') throw new Error('Histórico de demonstração não corre em produção.');

const prisma = new PrismaClient();
const TENANT = 'demo';
const DAYS = 60;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = HOUR; // Angola: UTC+1

// Gerador determinístico: o mesmo histórico em todas as máquinas.
let seed = 20261212;
const rand = () => {
  // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];

/** Clientes por hora (almoço e jantar), multiplicado pelo dia da semana. */
const HOURLY = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.3, 1.4, 2.4, 1.5, 0.5, 0.4, 0.6, 1.0, 2.1, 2.8, 1.8, 0.9, 0.3];
const WEEKDAY = [1.25, 0.65, 0.75, 0.85, 0.95, 1.2, 1.45]; // dom … sáb
const METHODS: Array<[PaymentMethod, number]> = [['CASH', 0.42], ['MULTICAIXA_EXPRESS', 0.36], ['CARD_TPA', 0.16], ['TRANSFER', 0.06]];

async function main() {
  const tenant = await prisma.tenant.findUnique({ where: { slug: TENANT } });
  if (!tenant) throw new Error('Restaurante demo não existe: corra primeiro o seed.');

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      const tables = await tx.diningTable.findMany();
      const dishes = await tx.dish.findMany({ where: { available: true }, include: { category: true } });
      const staff = await tx.staffUser.findMany({ where: { role: { in: ['WAITER', 'CASHIER', 'MANAGER'] } } });
      const mains = dishes.filter((d) => ['Pratos', 'Grelhados'].includes(d.category.name));
      const sides = dishes.filter((d) => ['Petiscos', 'Sobremesas'].includes(d.category.name));
      const drinks = dishes.filter((d) => d.category.name === 'Bebidas');

      // Limpa o histórico anterior (só contas fechadas; as abertas no salão ficam).
      const closed = await tx.tab.findMany({ where: { status: 'CLOSED' }, select: { id: true } });
      const ids = closed.map((t) => t.id);
      await tx.payment.deleteMany({ where: { tabId: { in: ids } } });
      await tx.order.deleteMany({ where: { tabId: { in: ids } } });
      await tx.tab.deleteMany({ where: { id: { in: ids } } });

      const now = Date.now();
      const todayStart = Math.floor((now + TZ) / DAY) * DAY - TZ;
      const tabs: object[] = [], orders: object[] = [], items: object[] = [], payments: object[] = [];

      for (let day = DAYS; day >= 0; day--) {
        const dayStart = todayStart - day * DAY;
        const weekday = new Date(dayStart + TZ).getUTCDay();
        const trend = 0.85 + 0.15 * ((DAYS - day) / DAYS); // crescimento ligeiro
        for (let h = 0; h < 24; h++) {
          const expected = HOURLY[h] * WEEKDAY[weekday] * trend * 2.2;
          let count = Math.floor(expected) + (rand() < expected % 1 ? 1 : 0);
          for (; count > 0; count--) {
            const opened = dayStart + h * HOUR + Math.floor(rand() * HOUR);
            const closedAt = opened + (45 + Math.floor(rand() * 50)) * 60_000;
            if (closedAt > now - 5 * 60_000) continue; // só contas já fechadas
            const people = 1 + Math.floor(rand() * 4);
            const tabId = randomUUID(), orderId = randomUUID();
            const table = pick(tables);
            const lines = new Map<string, { d: (typeof dishes)[number]; q: number }>();
            const add = (d: (typeof dishes)[number] | undefined, q = 1) => {
              if (!d) return;
              const cur = lines.get(d.id);
              lines.set(d.id, { d, q: (cur?.q ?? 0) + q });
            };
            for (let p = 0; p < people; p++) {
              add(pick(mains));
              add(pick(drinks), 1 + (rand() < 0.4 ? 1 : 0));
              if (rand() < 0.35) add(pick(sides));
            }
            const total = [...lines.values()].reduce((s, l) => s + l.d.price * l.q, 0);
            const kitchenMin = 8 + Math.floor(rand() * 12) + (HOURLY[h] > 2 ? 4 : 0);

            tabs.push({ id: tabId, tenantId: tenant.id, tableId: table.id, status: 'CLOSED', people, openedById: pick(staff)?.id, openedAt: new Date(opened), billRequestedAt: new Date(closedAt - 8 * 60_000), closedAt: new Date(closedAt) });
            orders.push({ id: orderId, tenantId: tenant.id, tableId: table.id, tabId, status: 'SERVED', currency: 'AOA', createdAt: new Date(opened + 5 * 60_000), updatedAt: new Date(closedAt), readyAt: new Date(opened + (5 + kitchenMin) * 60_000) });
            for (const l of lines.values()) items.push({ tenantId: tenant.id, orderId, dishId: l.d.id, name: l.d.name, unitPrice: l.d.price, quantity: l.q });

            let r = rand(), method: PaymentMethod = 'CASH';
            for (const [m, w] of METHODS) { if ((r -= w) <= 0) { method = m; break; } }
            payments.push({ tenantId: tenant.id, tabId, method, amount: total, createdById: pick(staff)?.id, createdAt: new Date(closedAt) });
          }
        }
      }

      await tx.tab.createMany({ data: tabs as never });
      await tx.order.createMany({ data: orders as never });
      await tx.orderItem.createMany({ data: items as never });
      await tx.payment.createMany({ data: payments as never });
      console.log(`Histórico de demonstração: ${tabs.length} contas, ${items.length} linhas, ${DAYS} dias (${tenant.name}).`);
    },
    { timeout: 120_000 },
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
