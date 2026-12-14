import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { DAY, TZ_OFFSET_MS } from './dashboard.queries';

const ts = (t: number) => new Date(t).toISOString().slice(0, 23);
const isoDay = (start: number) => new Date(start + TZ_OFFSET_MS).toISOString().slice(0, 10);
const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

/**
 * Relatórios de um intervalo de dias (Angola, UTC+1).
 * Vendas = consumo de pedidos não recusados nem por confirmar (a mesma regra do Painel).
 * Recebido = pagamentos registados na caixa.
 */
@Injectable()
export class ReportsQueries {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  range(tenantId: string, from: number, to: number) {
    const end = to + DAY;
    return this.prisma.withTenant(tenantId, async (tx) => {
      const SALES = `o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION')`;
      const daily = await tx.$queryRawUnsafe<Array<{ day: string; sales: bigint; orders: bigint; tickets: bigint }>>(
        `SELECT to_char(o.created_at + interval '1 hour', 'YYYY-MM-DD') AS day,
                SUM(oi.unit_price * oi.quantity)::bigint AS sales, COUNT(DISTINCT o.id)::bigint AS orders, COUNT(DISTINCT COALESCE(o.tab_id, o.id))::bigint AS tickets
         FROM orders o JOIN order_items oi ON oi.order_id = o.id
         WHERE ${SALES} AND o.created_at >= $1::timestamp AND o.created_at < $2::timestamp GROUP BY 1`, ts(from), ts(end));
      const received = await tx.$queryRaw<Array<{ day: string; amount: bigint }>>`
        SELECT to_char(created_at + interval '1 hour', 'YYYY-MM-DD') AS day, SUM(amount)::bigint AS amount FROM payments
        WHERE created_at >= ${ts(from)}::timestamp AND created_at < ${ts(end)}::timestamp GROUP BY 1`;
      const products = await tx.$queryRawUnsafe<Array<{ name: string; category: string | null; qty: bigint; amount: bigint }>>(
        `SELECT MAX(oi.name) AS name, MAX(c.name) AS category, SUM(oi.quantity)::bigint AS qty, SUM(oi.unit_price * oi.quantity)::bigint AS amount
         FROM orders o JOIN order_items oi ON oi.order_id = o.id LEFT JOIN dishes d ON d.id = oi.dish_id LEFT JOIN categories c ON c.id = d.category_id
         WHERE ${SALES} AND o.created_at >= $1::timestamp AND o.created_at < $2::timestamp GROUP BY oi.dish_id ORDER BY amount DESC`, ts(from), ts(end));
      const methods = await tx.$queryRaw<Array<{ method: string; amount: bigint; count: bigint }>>`
        SELECT method::text, SUM(amount)::bigint AS amount, COUNT(*)::bigint AS count FROM payments
        WHERE created_at >= ${ts(from)}::timestamp AND created_at < ${ts(end)}::timestamp GROUP BY 1`;
      const staff = await tx.$queryRaw<Array<{ name: string | null; amount: bigint; count: bigint }>>`
        SELECT s.name, SUM(p.amount)::bigint AS amount, COUNT(DISTINCT p.tab_id)::bigint AS count FROM payments p LEFT JOIN staff_users s ON s.id = p.created_by_id
        WHERE p.created_at >= ${ts(from)}::timestamp AND p.created_at < ${ts(end)}::timestamp GROUP BY s.name ORDER BY amount DESC`;
      const [cancelled] = await tx.$queryRaw<Array<{ count: bigint; amount: bigint | null }>>`
        SELECT COUNT(DISTINCT o.id)::bigint AS count, SUM(oi.unit_price * oi.quantity)::bigint AS amount FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status = 'CANCELLED' AND o.created_at >= ${ts(from)}::timestamp AND o.created_at < ${ts(end)}::timestamp`;

      const byDay = new Map(daily.map((d) => [d.day, d]));
      const recByDay = new Map(received.map((r) => [r.day, n(r.amount)]));
      const days = [];
      for (let t = from; t < end; t += DAY) {
        const k = isoDay(t), d = byDay.get(k);
        days.push({ date: k, sales: n(d?.sales), orders: n(d?.orders), tickets: n(d?.tickets), received: recByDay.get(k) ?? 0 });
      }
      const sales = days.reduce((a, d) => a + d.sales, 0), tickets = days.reduce((a, d) => a + d.tickets, 0);
      const cats = new Map<string, { qty: number; amount: number }>();
      for (const p of products) {
        const k = p.category ?? 'Sem categoria', c = cats.get(k) ?? { qty: 0, amount: 0 };
        c.qty += n(p.qty); c.amount += n(p.amount);
        cats.set(k, c);
      }
      return {
        from: isoDay(from), to: isoDay(to),
        totals: {
          sales, received: days.reduce((a, d) => a + d.received, 0), orders: days.reduce((a, d) => a + d.orders, 0), tickets,
          avgTicket: tickets ? Math.round(sales / tickets) : 0, cancelledOrders: n(cancelled?.count), cancelledAmount: n(cancelled?.amount),
        },
        days,
        products: products.map((p) => ({ name: p.name, category: p.category ?? 'Sem categoria', qty: n(p.qty), amount: n(p.amount) })),
        categories: [...cats].map(([name, c]) => ({ name, ...c })).sort((a, b) => b.amount - a.amount),
        methods: methods.map((m) => ({ method: m.method, amount: n(m.amount), count: n(m.count) })).sort((a, b) => b.amount - a.amount),
        staff: staff.map((s) => ({ name: s.name ?? '—', amount: n(s.amount), tabs: n(s.count) })),
      };
    });
  }
}
