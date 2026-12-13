import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { InProcessEventBus } from '../../infrastructure/events/in-process-event-bus';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import type { DomainEvent } from '../../shared/domain-event';
import { consumption } from './stock-math';

/** Estados em que o pedido já foi para a cozinha. */
const IN_KITCHEN = ['CONFIRMED', 'IN_PREPARATION', 'READY', 'SERVED'] as const;

/**
 * Desconto automático das receitas e "esgotado pelo stock".
 * Ouve os eventos dos pedidos: quando um pedido vai para a cozinha (lançado no POS ou confirmado do QR),
 * desconta uma só vez os ingredientes de cada prato.
 */
@Injectable()
export class StockService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Stock');
  private sub?: Subscription;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InProcessEventBus) private readonly bus: InProcessEventBus,
  ) {}

  onModuleInit() {
    this.sub = this.bus.stream().subscribe((e) => {
      const ev = e as DomainEvent & { orderId?: string; to?: string };
      const toKitchen = e.name === 'ordering.order_placed' || (e.name === 'ordering.order_status_changed' && ev.to === 'CONFIRMED');
      if (toKitchen && ev.orderId) {
        this.deductForOrder(e.tenantId, ev.orderId).catch((err: Error) => this.logger.error(`desconto do pedido ${ev.orderId}: ${err.message}`));
      }
    });
  }

  onModuleDestroy() {
    this.sub?.unsubscribe();
  }

  /**
   * Desconta as receitas de um pedido que já está na cozinha. Seguro contra repetições:
   * o pedido é marcado (stock_deducted_at) na mesma transacção, e só uma vez.
   * Devolve o número de artigos descontados (0 se não havia nada a fazer).
   */
  async deductForOrder(tenantId: string, orderId: string): Promise<number> {
    const n = await this.prisma.withTenant(tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { stockDeduct: true } });
      if (!tenant?.stockDeduct) return 0;
      const claimed = await tx.order.updateMany({
        where: { id: orderId, stockDeductedAt: null, status: { in: [...IN_KITCHEN] } },
        data: { stockDeductedAt: new Date() },
      });
      if (claimed.count !== 1) return 0;

      const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { items: { select: { dishId: true, quantity: true } } } });
      const dishIds = [...new Set(order.items.map((i) => i.dishId))];
      const lines = await tx.recipeLine.findMany({ where: { dishId: { in: dishIds } }, select: { dishId: true, itemId: true, qty: true } });
      if (!lines.length) return 0;
      const recipes = new Map<string, Array<{ itemId: string; qty: number }>>();
      for (const l of lines) recipes.set(l.dishId, [...(recipes.get(l.dishId) ?? []), { itemId: l.itemId, qty: l.qty }]);

      const use = consumption(order.items, recipes);
      const items = await tx.stockItem.findMany({ where: { id: { in: [...use.keys()] } }, select: { id: true, avgCost: true } });
      for (const it of items) {
        const qty = use.get(it.id) ?? 0;
        if (qty <= 0) continue;
        await tx.stockItem.update({ where: { id: it.id }, data: { qty: { decrement: qty } } });
        await tx.stockMove.create({ data: { tenantId, itemId: it.id, kind: 'SALE', qty: -qty, unitCost: it.avgCost, orderId } });
      }
      await this.refreshStockOut(tx, tenantId);
      return items.length;
    });
    return n;
  }

  /**
   * Põe ou tira o "esgotado pelo stock" de cada prato com receita: esgotado quando
   * algum ingrediente não chega para uma dose. Com a regra desligada, nenhum prato fica esgotado pelo stock.
   */
  async refreshStockOut(tx: Tx, tenantId: string) {
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { stockAutoOff: true } });
    if (!tenant?.stockAutoOff) {
      await tx.dish.updateMany({ where: { stockOut: true }, data: { stockOut: false } });
      return;
    }
    const lines = await tx.recipeLine.findMany({ select: { dishId: true, qty: true, item: { select: { qty: true, active: true } } } });
    const short = new Set<string>();
    const withRecipe = new Set<string>();
    for (const l of lines) {
      withRecipe.add(l.dishId);
      if (!l.item.active || l.item.qty < l.qty) short.add(l.dishId);
    }
    await tx.dish.updateMany({ where: { id: { in: [...short] }, stockOut: false }, data: { stockOut: true } });
    await tx.dish.updateMany({ where: { id: { notIn: [...short] }, stockOut: true }, data: { stockOut: false } });
    return { withRecipe: withRecipe.size, out: short.size };
  }
}
