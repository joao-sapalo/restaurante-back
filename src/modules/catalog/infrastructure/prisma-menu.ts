import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { MenuReader } from '../../../shared/ports';

@Injectable()
export class PrismaMenu implements MenuReader {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  getDishes(tenantId: string, dishIds: string[]) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.dish.findMany({ where: { id: { in: dishIds } }, select: { id: true, name: true, price: true, currency: true, available: true, showInMenu: true, showInPos: true } }),
    );
  }

  /** Repare: nenhum filtro por tenant_id aqui. É o RLS que garante o isolamento. */
  async getMenu(tenantId: string) {
    const categories = await this.prisma.withTenant(tenantId, (tx) =>
      tx.category.findMany({ orderBy: { position: 'asc' }, include: { dishes: { where: { showInMenu: true }, orderBy: { position: 'asc' } } } }),
    );
    return categories.map((c) => ({
      id: c.id,
      name: c.name,
      dishes: c.dishes.map((d) => ({
        id: d.id, name: d.name, description: d.description, price: d.price, currency: d.currency,
        allergens: d.allergens, available: d.available,
        media: { imageUrl: d.imageUrl ?? '', videoHlsUrl: d.videoHlsUrl ?? d.videoUrl ?? undefined, modelGlbUrl: d.modelGlbUrl ?? undefined, modelUsdzUrl: d.modelUsdzUrl ?? undefined },
      })),
    })).filter((c) => c.dishes.length > 0);
  }
}
