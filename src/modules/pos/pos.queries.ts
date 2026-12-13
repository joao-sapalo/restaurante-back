import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { tabTotals } from '../tabs/infrastructure/prisma-tab.repository';

export type TableState = 'FREE' | 'OCCUPIED' | 'BILL_REQUESTED';
const optionLabels = (raw: unknown) => (Array.isArray(raw) ? (raw as Array<{ label: string }>).map((o) => o.label) : []);
const ITEM_STATE: Record<string, string> = {
  PENDING_CONFIRMATION: 'A confirmar', CONFIRMED: 'Na cozinha', IN_PREPARATION: 'Em preparação', READY: 'Pronto a servir', SERVED: 'Servido', CANCELLED: 'Cancelado',
};

/** Lado de leitura do POS: devolve exactamente o que cada ecrã precisa. */
@Injectable()
export class PosQueries {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  floor(tenantId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const tables = await tx.diningTable.findMany({ where: { active: true }, orderBy: { number: 'asc' } });
      const open = await tx.$queryRaw<Array<{ id: string; table_id: string; opened_at: Date; bill_requested_at: Date | null; people: number; total: bigint; paid: bigint }>>`
        SELECT t.id, t.table_id, t.opened_at, t.bill_requested_at, t.people,
          COALESCE((SELECT SUM(oi.unit_price * oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                    WHERE o.tab_id = t.id AND o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION')), 0) AS total,
          COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.tab_id = t.id), 0) AS paid
        FROM tabs t WHERE t.status = 'OPEN'`;
      const byTable = new Map(open.map((t) => [t.table_id, t]));
      const pending = await tx.order.groupBy({ by: ['tableId'], where: { status: 'PENDING_CONFIRMATION' }, _count: { _all: true } });
      const pendingByTable = new Map(pending.map((p) => [p.tableId, p._count._all]));
      // Zonas pela ordem da primeira mesa (a sala principal costuma ter as mesas 1, 2, …)
      const zones = [...new Set(tables.map((t) => t.zone))];
      return {
        zones,
        tables: tables.map((t) => {
          const tab = byTable.get(t.id);
          const state: TableState = !tab ? 'FREE' : tab.bill_requested_at ? 'BILL_REQUESTED' : 'OCCUPIED';
          return {
            id: t.id, number: t.number, label: t.label, zone: t.zone, seats: t.seats, shape: t.shape,
            x: t.posX, y: t.posY, w: t.width, h: t.height, state,
            pendingOrders: pendingByTable.get(t.id) ?? 0, waiterCalledAt: t.waiterCalledAt?.toISOString() ?? null,
            tab: tab ? { id: tab.id, openedAt: tab.opened_at.toISOString(), people: tab.people, total: Number(tab.total), paid: Number(tab.paid) } : null,
          };
        }),
      };
    });
  }

  table(tenantId: string, tableId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const table = await tx.diningTable.findUnique({ where: { id: tableId } });
      if (!table) return null;
      const tab = await tx.tab.findFirst({
        where: { tableId, status: 'OPEN' },
        include: { orders: { orderBy: { createdAt: 'asc' }, include: { items: true } }, payments: { orderBy: { createdAt: 'asc' } } },
      });
      const base = { id: table.id, number: table.number, label: table.label, zone: table.zone, seats: table.seats, waiterCalledAt: table.waiterCalledAt?.toISOString() ?? null };
      if (!tab) return { table: base, tab: null };
      const { total, paid } = await tabTotals(tx, tab.id);
      return {
        table: base,
        tab: {
          id: tab.id, openedAt: tab.openedAt.toISOString(), people: tab.people, billRequestedAt: tab.billRequestedAt?.toISOString() ?? null,
          total, paid, remaining: total - paid,
          items: tab.orders.flatMap((o) =>
            o.items.map((i) => ({
              id: i.id, orderId: o.id, name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, notes: i.notes, options: optionLabels(i.options),
              status: o.status, state: ITEM_STATE[o.status] ?? o.status,
            })),
          ),
          payments: tab.payments.map((p) => ({ id: p.id, method: p.method, amount: p.amount, change: p.change, reference: p.reference, createdAt: p.createdAt.toISOString() })),
        },
      };
    });
  }

  /** Limpa a chamada ao empregado. Devolve false se a mesa não existir. */
  async answerWaiterCall(tenantId: string, tableId: string) {
    const r = await this.prisma.withTenant(tenantId, (tx) => tx.diningTable.updateMany({ where: { id: tableId }, data: { waiterCalledAt: null } }));
    return r.count === 1;
  }

  catalog(tenantId: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.category.findMany({
        orderBy: { position: 'asc' },
        select: { id: true, name: true, dishes: { where: { showInPos: true }, orderBy: { position: 'asc' }, select: { id: true, name: true, price: true, currency: true, available: true, modelGlbUrl: true } } },
      }),
    ).then((cats) => cats.map((c) => ({ ...c, dishes: c.dishes.map(({ modelGlbUrl, ...d }) => ({ ...d, has3d: Boolean(modelGlbUrl) })) })));
  }
}
