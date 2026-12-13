import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type Tx } from '../../../infrastructure/prisma/prisma.service';
import { Tab, TabRuleError, type NewPayment } from '../domain/tab.entity';
import type { TabOpener, TabRepository } from '../domain/tab.repository';

/** Total consumido (pedidos confirmados, não cancelados) e total pago de uma conta. */
export async function tabTotals(tx: Tx, tabId: string): Promise<{ total: number; paid: number }> {
  const [row] = await tx.$queryRaw<Array<{ total: bigint | null; paid: bigint | null }>>`
    SELECT
      (SELECT COALESCE(SUM(oi.unit_price * oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.tab_id = ${tabId}::uuid AND o.status NOT IN ('CANCELLED', 'PENDING_CONFIRMATION')) AS total,
      (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.tab_id = ${tabId}::uuid) AS paid`;
  return { total: Number(row?.total ?? 0), paid: Number(row?.paid ?? 0) };
}

@Injectable()
export class PrismaTabRepository implements TabRepository, TabOpener {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async findById(tenantId: string, tabId: string): Promise<Tab | null> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const row = await tx.tab.findUnique({ where: { id: tabId } });
      if (!row) return null;
      const { total, paid } = await tabTotals(tx, tabId);
      return new Tab(row.id, row.tenantId, row.tableId, row.status, total, paid, row.billRequestedAt);
    });
  }

  async savePayment(tab: Tab, payment: NewPayment, staffId: string | null) {
    return this.prisma.withTenant(tab.tenantId, async (tx) => {
      // Bloqueia a conta para que dois pagamentos simultâneos não paguem a mais.
      await tx.$queryRaw`SELECT id FROM tabs WHERE id = ${tab.id}::uuid FOR UPDATE`;
      // Um pedido do QR por confirmar ficaria fora da conta: resolve-se antes de cobrar.
      const pending = await tx.order.count({ where: { tabId: tab.id, status: 'PENDING_CONFIRMATION' } });
      if (pending > 0) throw new TabRuleError('Há pedidos do QR por confirmar nesta mesa. Confirme-os ou recuse-os antes de cobrar.');
      const { total, paid } = await tabTotals(tx, tab.id);
      if (paid + payment.amount > total) throw new TabRuleError('A conta mudou entretanto. Actualize e tente de novo.');

      const created = await tx.payment.create({
        data: {
          tenantId: tab.tenantId, tabId: tab.id, method: payment.method, amount: payment.amount,
          received: payment.received, change: payment.change, customerNif: payment.customerNif, reference: payment.reference, createdById: staffId,
        },
      });
      if (paid + payment.amount === total) {
        await tx.tab.update({ where: { id: tab.id }, data: { status: 'CLOSED', closedAt: new Date() } });
      }
      return { paymentId: created.id };
    });
  }

  async saveBillRequest(tab: Tab) {
    await this.prisma.withTenant(tab.tenantId, (tx) =>
      tx.tab.update({ where: { id: tab.id }, data: { billRequestedAt: tab.billRequestedAt } }),
    );
  }

  async closeEmpty(tab: Tab) {
    await this.prisma.withTenant(tab.tenantId, async (tx) => {
      // Bloqueia a conta: um pedido ou pagamento que chegue ao mesmo tempo não fica órfão.
      await tx.$queryRaw`SELECT id FROM tabs WHERE id = ${tab.id}::uuid FOR UPDATE`;
      const [orders, payments] = await Promise.all([
        tx.order.count({ where: { tabId: tab.id, status: { not: 'CANCELLED' } } }),
        tx.payment.count({ where: { tabId: tab.id } }),
      ]);
      if (orders > 0 || payments > 0) throw new TabRuleError('A conta tem consumo: registe o pagamento para a fechar.');
      const r = await tx.tab.updateMany({ where: { id: tab.id, status: 'OPEN' }, data: { status: 'CLOSED', closedAt: new Date() } });
      if (r.count !== 1) throw new TabRuleError('A conta já está fechada.');
    });
  }

  async ensureOpenTab(tenantId: string, tableId: string, opts?: { people?: number; openedById?: string }) {
    const find = () => this.prisma.withTenant(tenantId, (tx) => tx.tab.findFirst({ where: { tableId, status: 'OPEN' }, select: { id: true } }));
    const existing = await find();
    if (existing) return { tabId: existing.id, created: false };
    try {
      const created = await this.prisma.withTenant(tenantId, (tx) =>
        tx.tab.create({ data: { tenantId, tableId, people: opts?.people ?? 1, openedById: opts?.openedById }, select: { id: true } }),
      );
      return { tabId: created.id, created: true };
    } catch (e) {
      // Outro empregado abriu a mesa no mesmo instante: usar essa conta.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await find();
        if (again) return { tabId: again.id, created: false };
      }
      throw e;
    }
  }
}
