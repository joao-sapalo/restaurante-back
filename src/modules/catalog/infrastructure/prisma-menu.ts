import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { MenuReader, type DishOptionGroup } from '../../../shared/ports';
import { OptionGroupSchema } from '../application/product-input';

/** Grupos de opções gravados em JSON; o que não passar na validação é ignorado. */
export function parseOptionGroups(raw: unknown): DishOptionGroup[] {
  const r = OptionGroupSchema.array().safeParse(raw);
  return r.success ? r.data : [];
}

@Injectable()
export class PrismaMenu implements MenuReader {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async getDishes(tenantId: string, dishIds: string[]) {
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.dish.findMany({ where: { id: { in: dishIds } }, select: { id: true, name: true, price: true, currency: true, available: true, stockOut: true, showInMenu: true, showInPos: true, optionGroups: true } }),
    );
    // Esgotado à mão ou pelo stock (falta um ingrediente da receita)
    return rows.map(({ stockOut, ...d }) => ({ ...d, available: d.available && !stockOut, optionGroups: parseOptionGroups(d.optionGroups) }));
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
        allergens: d.allergens, available: d.available && !d.stockOut, prepMinutes: d.prepMinutes, optionGroups: parseOptionGroups(d.optionGroups),
        media: { imageUrl: d.imageUrl ?? '', videoHlsUrl: d.videoHlsUrl ?? d.videoUrl ?? undefined, modelGlbUrl: d.modelGlbUrl ?? undefined, modelUsdzUrl: d.modelUsdzUrl ?? undefined },
      })),
    })).filter((c) => c.dishes.length > 0);
  }
}
