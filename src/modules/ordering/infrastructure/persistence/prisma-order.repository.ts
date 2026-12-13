import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Order, type ChosenOption } from '../../domain/entities/order.entity';
import { Money } from '../../domain/value-objects/money.vo';
import { OrderRepository } from '../../domain/repositories/order.repository';
import { PrismaService } from '../../../../infrastructure/prisma/prisma.service';

/** Adaptador: traduz entre a entidade de domínio Order e as tabelas orders/order_items. */
@Injectable()
export class PrismaOrderRepository implements OrderRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async save(order: Order): Promise<void> {
    const currency = order.total().currency;
    await this.prisma.withTenant(order.tenantId, async (tx) => {
      const exists = await tx.order.findUnique({ where: { id: order.id }, select: { id: true } });
      if (exists) {
        // Os itens são imutáveis depois de o pedido ser feito; só o estado muda.
        const now = new Date();
        const stamps = order.status === 'READY' ? { readyAt: now } : order.status === 'CONFIRMED' ? { confirmedAt: now } : {};
        await tx.order.update({ where: { id: order.id }, data: { status: order.status, ...stamps } });
        return;
      }
      await tx.order.create({
        data: {
          id: order.id, tenantId: order.tenantId, tableId: order.tableId, tabId: order.tabId, status: order.status, currency,
          confirmedAt: order.status === 'CONFIRMED' ? new Date() : null,
          items: {
            create: order.items.map((i) => ({
              tenantId: order.tenantId, dishId: i.dishId, name: i.name, unitPrice: i.unitPrice.amount, quantity: i.quantity, notes: i.notes, options: (i.options ?? []) as unknown as Prisma.InputJsonValue,
            })),
          },
        },
      });
    });
  }

  async findById(tenantId: string, id: string): Promise<Order | null> {
    const row = await this.prisma.withTenant(tenantId, (tx) => tx.order.findUnique({ where: { id }, include: { items: true } }));
    if (!row) return null;
    return Order.restore({
      id: row.id, tenantId: row.tenantId, tableId: row.tableId, tabId: row.tabId, status: row.status,
      items: row.items.map((i) => ({ dishId: i.dishId, name: i.name, unitPrice: Money.of(i.unitPrice, row.currency), quantity: i.quantity, notes: i.notes ?? undefined, options: Array.isArray(i.options) ? (i.options as unknown as ChosenOption[]) : [] })),
    });
  }
}
