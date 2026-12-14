import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

export type Period = 'day' | 'week' | 'month';

/**
 * Angola usa UTC+1 o ano todo (sem hora de verão). Quando houver restaurantes noutros fusos,
 * passa a ser um campo do tenant.
 */
export const TZ_OFFSET_MS = 60 * 60 * 1000;
const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const LATE_KITCHEN_MIN = 20;
const LATE_BILL_MIN = 10;

const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEKDAYS_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/** Início do dia local (em instante UTC) que contém `t`. */
export function localDayStart(t: number): number {
  return Math.floor((t + TZ_OFFSET_MS) / DAY) * DAY - TZ_OFFSET_MS;
}
const localDate = (t: number) => new Date(t + TZ_OFFSET_MS); // usar getUTC* para ler a data/hora local

interface Window { start: number; end: number }
interface Buckets { labels: string[]; starts: number[]; size: number }

/** Janelas e colunas de cada período. A comparação usa sempre um intervalo do mesmo tamanho, até à mesma hora. */
function plan(period: Period, now: number) {
  const today = localDayStart(now);
  if (period === 'day') {
    const cur: Window = { start: today, end: now };
    const prev: Window = { start: today - 7 * DAY, end: now - 7 * DAY };
    const starts = Array.from({ length: 24 }, (_, h) => today + h * HOUR);
    return {
      cur, prev, prevFull: { start: prev.start, end: prev.start + DAY },
      buckets: { labels: starts.map((_, h) => `${h}h`), starts, size: HOUR } as Buckets,
      prevLabel: `${WEEKDAYS_LONG[localDate(prev.start).getUTCDay()].replace(/^./, (c) => c.toUpperCase())} passada`, curLabel: 'Hoje',
      vs: `vs ${WEEKDAYS_LONG[localDate(prev.start).getUTCDay()]} passada`, title: 'Vendas por hora',
    };
  }
  const days = period === 'week' ? 7 : 30;
  const first = today - (days - 1) * DAY;
  const cur: Window = { start: first, end: now };
  const prev: Window = { start: first - days * DAY, end: now - days * DAY };
  const starts = Array.from({ length: days }, (_, i) => first + i * DAY);
  const labels = starts.map((s) => {
    const d = localDate(s);
    return period === 'week' ? WEEKDAYS[d.getUTCDay()] : `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
  });
  return {
    cur, prev, prevFull: { start: prev.start, end: prev.start + days * DAY },
    buckets: { labels, starts, size: DAY } as Buckets,
    curLabel: period === 'week' ? 'Últimos 7 dias' : 'Últimos 30 dias',
    prevLabel: period === 'week' ? '7 dias anteriores' : '30 dias anteriores',
    vs: period === 'week' ? 'vs 7 dias anteriores' : 'vs 30 dias anteriores', title: 'Vendas por dia',
  };
}

@Injectable()
export class DashboardQueries {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  overview(tenantId: string, period: Period, now = Date.now()) {
    const p = plan(period, now);
    const d = (t: number) => new Date(t);
    // As colunas são timestamp sem fuso, em UTC: compara-se com texto UTC sem fuso para não depender do fuso da sessão do Postgres.
    const ts = (t: number) => new Date(t).toISOString().slice(0, 23);
    return this.prisma.withTenant(tenantId, async (tx) => {
      // Vendas = itens de pedidos não cancelados, agrupados por hora (UTC; Angola tem desvio de hora inteira).
      const hourly = await tx.$queryRaw<Array<{ hour: Date; amount: bigint }>>`
        SELECT date_trunc('hour', o.created_at) AS hour, SUM(oi.unit_price * oi.quantity)::bigint AS amount
        FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION') AND o.created_at >= ${ts(Math.min(p.prev.start, p.cur.start))}::timestamp AND o.created_at < ${ts(Math.max(p.cur.end, p.prevFull.end))}::timestamp
        GROUP BY 1`;

      const kpi = async (w: Window) => {
        const [r] = await tx.$queryRaw<Array<{ sales: bigint | null; orders: bigint; tickets: bigint; kitchen: number | null }>>`
          SELECT
            (SELECT SUM(oi.unit_price * oi.quantity) FROM orders o JOIN order_items oi ON oi.order_id = o.id
              WHERE o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION') AND o.created_at >= ${ts(w.start)}::timestamp AND o.created_at < ${ts(w.end)}::timestamp)::bigint AS sales,
            COUNT(*) AS orders,
            COUNT(DISTINCT COALESCE(o.tab_id, o.id)) AS tickets,
            (AVG(EXTRACT(EPOCH FROM (o.ready_at - o.created_at))) FILTER (WHERE o.ready_at IS NOT NULL) / 60)::float AS kitchen
          FROM orders o WHERE o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION') AND o.created_at >= ${ts(w.start)}::timestamp AND o.created_at < ${ts(w.end)}::timestamp`;
        const sales = Number(r?.sales ?? 0), tickets = Number(r?.tickets ?? 0);
        return { sales, orders: Number(r?.orders ?? 0), avgTicket: tickets ? Math.round(sales / tickets) : 0, kitchenMinutes: r?.kitchen == null ? null : Math.round(r.kitchen) };
      };
      const [cur, prev] = [await kpi(p.cur), await kpi(p.prev)];

      const [tables, openTabs] = await Promise.all([tx.diningTable.count({ where: { active: true } }), tx.tab.count({ where: { status: 'OPEN' } })]);

      const payments = await tx.$queryRaw<Array<{ method: string; amount: bigint }>>`
        SELECT method::text, SUM(amount)::bigint AS amount FROM payments
        WHERE created_at >= ${ts(p.cur.start)}::timestamp AND created_at < ${ts(p.cur.end)}::timestamp GROUP BY 1`;
      const closedTabs = await tx.tab.count({ where: { status: 'CLOSED', closedAt: { gte: d(p.cur.start), lt: d(p.cur.end) } } });

      const top = await tx.$queryRaw<Array<{ dish_id: string; name: string; qty: bigint; amount: bigint }>>`
        SELECT oi.dish_id, MAX(oi.name) AS name, SUM(oi.quantity)::bigint AS qty, SUM(oi.unit_price * oi.quantity)::bigint AS amount
        FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION') AND o.created_at >= ${ts(p.cur.start)}::timestamp AND o.created_at < ${ts(p.cur.end)}::timestamp
        GROUP BY oi.dish_id ORDER BY amount DESC LIMIT 5`;

      // ---------- alertas (estado actual, não dependem do período) ----------
      const soldOut = await tx.dish.findMany({ where: { showInMenu: true, OR: [{ available: false }, { stockOut: true }] }, select: { name: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } });
      const late = await tx.order.findMany({
        where: { status: { in: ['CONFIRMED', 'IN_PREPARATION'] }, createdAt: { lt: d(now - LATE_KITCHEN_MIN * 60_000) } },
        select: { createdAt: true, table: { select: { label: true } } }, orderBy: { createdAt: 'asc' },
      });
      const bills = await tx.$queryRaw<Array<{ label: string; requested: Date; remaining: bigint }>>`
        SELECT dt.label, t.bill_requested_at AS requested,
          (COALESCE((SELECT SUM(oi.unit_price * oi.quantity) FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.tab_id = t.id AND o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION')), 0)
           - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.tab_id = t.id), 0))::bigint AS remaining
        FROM tabs t JOIN dining_tables dt ON dt.id = t.table_id
        WHERE t.status = 'OPEN' AND t.bill_requested_at < ${ts(now - LATE_BILL_MIN * 60_000)}::timestamp ORDER BY t.bill_requested_at ASC`;

      // ---------- série do gráfico ----------
      const byHour = new Map(hourly.map((h) => [h.hour.getTime(), Number(h.amount)]));
      const sum = (from: number, size: number) => {
        let s = 0;
        for (let t = from; t < from + size; t += HOUR) s += byHour.get(t) ?? 0;
        return s;
      };
      const shift = p.cur.start - p.prev.start;
      let current: Array<number | null> = p.buckets.starts.map((s) => (s > now ? null : sum(s, p.buckets.size)));
      let previous = p.buckets.starts.map((s) => sum(s - shift, p.buckets.size));
      let labels = p.buckets.labels;
      if (period === 'day') {
        // Mostra só as horas com movimento (hoje ou no mesmo dia da semana passada), com margem; mínimo 11h–23h.
        const active = p.buckets.starts.map((_, i) => (current[i] ?? 0) > 0 || previous[i] > 0);
        const firstActive = active.indexOf(true), lastActive = active.lastIndexOf(true);
        const from = Math.min(firstActive < 0 ? 11 : firstActive, 11), to = Math.max(lastActive, 23);
        current = current.slice(from, to + 1);
        previous = previous.slice(from, to + 1);
        labels = labels.slice(from, to + 1);
      }

      const minutes = (t: Date) => Math.floor((now - t.getTime()) / 60_000);
      const kz = (minor: number) => `${String(Math.round(minor / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} Kz`;
      const alerts: Array<{ level: 'critical' | 'warning'; kind: string; title: string; detail: string; href: string }> = [];
      if (soldOut.length) {
        alerts.push({
          level: 'critical', kind: 'sold-out', href: '/produtos?filtro=esgotados',
          title: soldOut.length === 1 ? `${soldOut[0].name} esgotado` : `${soldOut.length} produtos esgotados`,
          detail: soldOut.length === 1 ? 'Aparece como esgotado no menu QR e no POS.' : soldOut.slice(0, 3).map((s) => s.name).join(', ') + (soldOut.length > 3 ? '…' : ''),
        });
      }
      if (late.length) {
        alerts.push({
          level: 'warning', kind: 'kitchen-late', href: '/salao',
          title: late.length === 1 ? `1 pedido há mais de ${LATE_KITCHEN_MIN} min na cozinha` : `${late.length} pedidos há mais de ${LATE_KITCHEN_MIN} min na cozinha`,
          detail: [...new Set(late.map((o) => o.table.label))].slice(0, 4).join(', ') + ` · o mais antigo há ${minutes(late[0].createdAt)} min`,
        });
      }
      for (const b of bills.slice(0, 3)) {
        alerts.push({
          level: 'warning', kind: 'bill-waiting', href: '/salao',
          title: `${b.label} com conta pedida há ${minutes(b.requested)} min`, detail: `${kz(Number(b.remaining))} por cobrar`,
        });
      }

      return {
        period, generatedAt: new Date(now).toISOString(), timezone: 'Africa/Luanda',
        labels: { current: p.curLabel, previous: p.prevLabel, vs: p.vs, chartTitle: p.title },
        kpis: { current: cur, previous: prev, occupancy: { occupied: openTabs, total: tables } },
        series: { labels, current, previous, unit: period === 'day' ? 'hour' : 'day' },
        payments: ['CASH', 'MULTICAIXA_EXPRESS', 'CARD_TPA', 'TRANSFER'].map((m) => ({ method: m, amount: Number(payments.find((x) => x.method === m)?.amount ?? 0) })),
        closedTabs,
        top: top.map((r) => ({ dishId: r.dish_id, name: r.name, qty: Number(r.qty), amount: Number(r.amount) })),
        alerts,
      };
    });
  }
}
