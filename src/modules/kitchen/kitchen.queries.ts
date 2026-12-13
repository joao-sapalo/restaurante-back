import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

export const ACTIVE_STATUSES = ['CONFIRMED', 'IN_PREPARATION', 'READY'] as const;

/** Lado de leitura (CQRS leve): devolve exactamente o que o ecrã da cozinha precisa. */
@Injectable()
export class KitchenQueries {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async activeOrders(tenantId: string) {
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.order.findMany({
        where: { status: { in: [...ACTIVE_STATUSES] } },
        orderBy: { createdAt: 'asc' },
        include: { table: { select: { label: true } }, items: { select: { name: true, quantity: true, notes: true, options: true } } },
      }),
    );
    return rows.map((o) => ({
      id: o.id,
      shortId: o.id.slice(0, 4).toUpperCase(),
      table: o.table.label,
      status: o.status,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      // As opções (acompanhamento, extras) aparecem na cozinha como texto curto
      items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, notes: i.notes, options: Array.isArray(i.options) ? (i.options as Array<{ label: string }>).map((x) => x.label) : [] })),
    }));
  }
}
