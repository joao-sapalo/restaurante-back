import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { DAY, localDayStart, TZ_OFFSET_MS } from '../reports/dashboard.queries';
import { tabTotals } from '../tabs/infrastructure/prisma-tab.repository';

const optionLabels = (raw: unknown) => (Array.isArray(raw) ? (raw as Array<{ label: string }>).map((o) => o.label) : []);
const ACTIVE = ['PENDING_CONFIRMATION', 'CONFIRMED', 'IN_PREPARATION', 'READY'] as const;
/** As colunas são timestamp sem fuso, em UTC */
const ts = (t: number) => new Date(t).toISOString().slice(0, 23);

/** "2026-12-14" (dia de Angola) → início desse dia em UTC. Sem data: hoje. */
export function dayStartOf(date: string | undefined, now = Date.now()): number {
  if (!date) return localDayStart(now);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError('Data inválida (AAAA-MM-DD).');
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - TZ_OFFSET_MS;
  if (Number.isNaN(t)) throw new RangeError('Data inválida (AAAA-MM-DD).');
  return t;
}
export const isoDay = (start: number) => new Date(start + TZ_OFFSET_MS).toISOString().slice(0, 10);

/** Leituras do dia-a-dia da sala: a lista de pedidos e o fecho de caixa. */
@Injectable()
export class OperationsQueries {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Pedidos de todas as mesas.
   * active: tudo o que ainda não foi servido (a confirmar, na cozinha, pronto), de qualquer dia.
   * today: todos os pedidos de hoje, incluindo os servidos e os recusados.
   */
  orders(tenantId: string, view: 'active' | 'today', now = Date.now()) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const rows = await tx.order.findMany({
        where: view === 'active' ? { status: { in: [...ACTIVE] } } : { createdAt: { gte: new Date(localDayStart(now)) } },
        orderBy: { createdAt: view === 'active' ? 'asc' : 'desc' },
        take: 300,
        include: { items: true, table: { select: { id: true, label: true, number: true } } },
      });
      return rows.map((o) => ({
        id: o.id, status: o.status, createdAt: o.createdAt.toISOString(), confirmedAt: o.confirmedAt?.toISOString() ?? null, readyAt: o.readyAt?.toISOString() ?? null,
        table: { id: o.table.id, label: o.table.label },
        total: o.items.reduce((a, i) => a + i.unitPrice * i.quantity, 0),
        items: o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, notes: i.notes, options: optionLabels(i.options) })),
      }));
    });
  }

  /** Caixa de um dia: o que entrou por método, cada pagamento, contas fechadas e o que ainda está por cobrar. */
  cash(tenantId: string, dayStart: number) {
    const end = dayStart + DAY;
    return this.prisma.withTenant(tenantId, async (tx) => {
      const payments = await tx.payment.findMany({
        where: { createdAt: { gte: new Date(dayStart), lt: new Date(end) } },
        orderBy: { createdAt: 'desc' },
        include: { tab: { select: { id: true, table: { select: { label: true } } } } },
      });
      const staffIds = [...new Set(payments.map((p) => p.createdById).filter((v): v is string => !!v))];
      const staff = new Map((await tx.staffUser.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));

      const byMethod = new Map<string, { amount: number; count: number }>();
      for (const p of payments) {
        const m = byMethod.get(p.method) ?? { amount: 0, count: 0 };
        m.amount += p.amount; m.count += 1;
        byMethod.set(p.method, m);
      }
      const received = payments.reduce((a, p) => a + p.amount, 0);
      const closed = await tx.tab.findMany({ where: { status: 'CLOSED', closedAt: { gte: new Date(dayStart), lt: new Date(end) } }, select: { id: true } });

      // Contas abertas agora (só faz sentido para hoje, mas mostra-se sempre o estado actual)
      const open = await tx.tab.findMany({ where: { status: 'OPEN' }, orderBy: { openedAt: 'asc' }, include: { table: { select: { id: true, label: true } } } });
      const openTabs = [];
      for (const t of open) {
        const tot = await tabTotals(tx, t.id);
        openTabs.push({ tabId: t.id, table: t.table, openedAt: t.openedAt.toISOString(), billRequested: !!t.billRequestedAt, total: tot.total, paid: tot.paid, due: tot.total - tot.paid });
      }
      // Consumo do dia (mesma regra do Painel): pedidos não recusados nem por confirmar
      const [sales] = await tx.$queryRaw<Array<{ amount: bigint | null }>>`
        SELECT SUM(oi.unit_price * oi.quantity)::bigint AS amount FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION') AND o.created_at >= ${ts(dayStart)}::timestamp AND o.created_at < ${ts(end)}::timestamp`;

      return {
        date: isoDay(dayStart),
        received,
        sales: Number(sales?.amount ?? 0),
        change: payments.reduce((a, p) => a + (p.change ?? 0), 0),
        closedTabs: closed.length,
        avgTicket: closed.length ? Math.round(received / closed.length) : 0,
        byMethod: (['CASH', 'MULTICAIXA_EXPRESS', 'CARD_TPA', 'TRANSFER'] as const).map((m) => ({ method: m, amount: byMethod.get(m)?.amount ?? 0, count: byMethod.get(m)?.count ?? 0 })),
        payments: payments.map((p) => ({
          id: p.id, at: p.createdAt.toISOString(), method: p.method, amount: p.amount, received: p.received, change: p.change, reference: p.reference,
          tabId: p.tab.id, table: p.tab.table.label, staff: p.createdById ? (staff.get(p.createdById) ?? '—') : '—',
        })),
        openTabs,
        openDue: openTabs.reduce((a, t) => a + t.due, 0),
      };
    });
  }
}
