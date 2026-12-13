import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { serviceAmount, tabTotals } from '../tabs/infrastructure/prisma-tab.repository';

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
      const open = await tx.$queryRaw<Array<{ id: string; table_id: string; opened_at: Date; bill_requested_at: Date | null; people: number; service_rate: number; total: bigint; paid: bigint }>>`
        SELECT t.id, t.table_id, t.opened_at, t.bill_requested_at, t.people, t.service_rate,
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
            tab: tab ? { id: tab.id, openedAt: tab.opened_at.toISOString(), people: tab.people, total: Number(tab.total) + serviceAmount(Number(tab.total), tab.service_rate), paid: Number(tab.paid) } : null,
          };
        }),
      };
    });
  }

  table(tenantId: string, tableId: string, serviceOffer = 0) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const table = await tx.diningTable.findUnique({ where: { id: tableId } });
      if (!table) return null;
      const tab = await tx.tab.findFirst({
        where: { tableId, status: 'OPEN' },
        include: { orders: { orderBy: { createdAt: 'asc' }, include: { items: true } }, payments: { orderBy: { createdAt: 'asc' } } },
      });
      const base = { id: table.id, number: table.number, label: table.label, zone: table.zone, seats: table.seats, waiterCalledAt: table.waiterCalledAt?.toISOString() ?? null };
      if (!tab) return { table: base, tab: null };
      const { items, service, serviceRate, total, paid } = await tabTotals(tx, tab.id);
      return {
        table: base,
        tab: {
          id: tab.id, openedAt: tab.openedAt.toISOString(), people: tab.people, billRequestedAt: tab.billRequestedAt?.toISOString() ?? null,
          // subtotal = consumo; service = taxa aplicada; serviceOffer = taxa que o restaurante propõe (0 = não usa)
          subtotal: items, serviceRate, service, serviceOffer, total, paid, remaining: total - paid,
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

  /**
   * Talão de uma conta (aberta = "conta" para o cliente conferir; fechada = talão de pagamento).
   * Junta as linhas iguais (mesmo prato, preço e opções). Não é factura: a emissão certificada (AGT) é outro módulo.
   */
  async receipt(tenantId: string, tabId: string) {
    const r = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { name: true, nif: true, phone: true, address: true, logoUrl: true, receiptFooter: true, currency: true },
    });
    return this.prisma.withTenant(tenantId, async (tx) => {
      const tab = await tx.tab.findUnique({
        where: { id: tabId },
        include: {
          table: { select: { label: true } },
          orders: { where: { status: { notIn: ['CANCELLED', 'PENDING_CONFIRMATION'] } }, orderBy: { createdAt: 'asc' }, include: { items: { include: { dish: { select: { vatRate: true } } } } } },
          payments: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!tab) return null;
      const totals = await tabTotals(tx, tabId);
      const staffIds = [...new Set([tab.openedById, ...tab.payments.map((p) => p.createdById)].filter((x): x is string => !!x))];
      const staff = new Map((await tx.staffUser.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));

      const lines = new Map<string, { name: string; options: string[]; quantity: number; unitPrice: number; total: number }>();
      let vat = 0;
      for (const o of tab.orders) {
        for (const i of o.items) {
          const options = optionLabels(i.options);
          const key = [i.dishId, i.unitPrice, options.join('|')].join('#');
          const line = lines.get(key) ?? { name: i.name, options, quantity: 0, unitPrice: i.unitPrice, total: 0 };
          line.quantity += i.quantity;
          line.total += i.unitPrice * i.quantity;
          lines.set(key, line);
          // IVA incluído no preço: parte = preço × taxa / (100 + taxa)
          const rate = i.dish.vatRate;
          vat += Math.round((i.unitPrice * i.quantity * rate) / (100 + rate));
        }
      }
      const cashier = tab.payments.at(-1)?.createdById;
      return {
        restaurant: r,
        number: tab.id.slice(0, 8).toUpperCase(),
        final: tab.status === 'CLOSED',
        table: tab.table.label,
        people: tab.people,
        openedAt: tab.openedAt.toISOString(),
        closedAt: tab.closedAt?.toISOString() ?? null,
        waiter: tab.openedById ? staff.get(tab.openedById) ?? null : null,
        cashier: cashier ? staff.get(cashier) ?? null : null,
        lines: [...lines.values()],
        subtotal: totals.items, serviceRate: totals.serviceRate, service: totals.service, total: totals.total, vat, paid: totals.paid, remaining: totals.total - totals.paid,
        payments: tab.payments.map((p) => ({ method: p.method, amount: p.amount, received: p.received, change: p.change, reference: p.reference })),
        customerNif: tab.payments.find((p) => p.customerNif)?.customerNif ?? null,
      };
    });
  }

  catalog(tenantId: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.category.findMany({
        orderBy: { position: 'asc' },
        select: { id: true, name: true, dishes: { where: { showInPos: true }, orderBy: { position: 'asc' }, select: { id: true, name: true, price: true, currency: true, available: true, stockOut: true, modelGlbUrl: true } } },
      }),
    ).then((cats) => cats.map((c) => ({ ...c, dishes: c.dishes.map(({ modelGlbUrl, stockOut, ...d }) => ({ ...d, available: d.available && !stockOut, stockOut, has3d: Boolean(modelGlbUrl) })) })));
  }
}
