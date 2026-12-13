import { Inject, Injectable } from '@nestjs/common';
import { PrismaService, type Tx } from '../../../infrastructure/prisma/prisma.service';
import type { StoredMedia } from '../../../infrastructure/storage/media-storage';
import { OptionGroupSchema, type OptionGroup, type ProductInput } from '../application/product-input';

export class ProductRuleError extends Error {}

function parseGroups(raw: unknown): OptionGroup[] {
  const r = OptionGroupSchema.array().safeParse(raw);
  return r.success ? r.data : [];
}

/** Gestão do catálogo (backoffice). Leitura e escrita num só sítio: são CRUD simples, sem regras de domínio ricas. */
@Injectable()
export class ProductAdmin {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  list(tenantId: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const categories = await tx.category.findMany({ orderBy: { position: 'asc' }, include: { _count: { select: { dishes: true } } } });
      const dishes = await tx.dish.findMany({ orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }] });
      return {
        categories: categories.map((c) => ({ id: c.id, name: c.name, count: c._count.dishes })),
        products: dishes.map((d) => ({
          id: d.id, name: d.name, code: d.code, categoryId: d.categoryId, price: d.price, available: d.available, stockOut: d.stockOut,
          showInMenu: d.showInMenu, showInPos: d.showInPos, allergens: d.allergens, imageUrl: d.imageUrl,
          hasPhoto: Boolean(d.imageUrl), hasVideo: Boolean(d.videoUrl || d.videoHlsUrl), has3d: Boolean(d.modelGlbUrl),
          optionGroups: parseGroups(d.optionGroups).length,
        })),
      };
    });
  }

  get(tenantId: string, id: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const d = await tx.dish.findUnique({ where: { id } });
      if (!d) return null;
      const editor = d.updatedById ? await tx.staffUser.findUnique({ where: { id: d.updatedById }, select: { name: true } }) : null;
      return {
        id: d.id, name: d.name, description: d.description, categoryId: d.categoryId, code: d.code, prepMinutes: d.prepMinutes,
        price: d.price, vatRate: d.vatRate, allergens: d.allergens, optionGroups: parseGroups(d.optionGroups),
        available: d.available, showInMenu: d.showInMenu, showInPos: d.showInPos,
        media: { imageUrl: d.imageUrl, videoUrl: d.videoUrl ?? d.videoHlsUrl, modelGlbUrl: d.modelGlbUrl, modelUsdzUrl: d.modelUsdzUrl },
        updatedAt: d.updatedAt.toISOString(), updatedBy: editor?.name ?? null,
      };
    });
  }

  create(tenantId: string, staffId: string, input: ProductInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      await this.assertCategory(tx, input.categoryId);
      await this.assertCodeFree(tx, input.code ?? null, null);
      const last = await tx.dish.aggregate({ where: { categoryId: input.categoryId }, _max: { position: true } });
      const d = await tx.dish.create({
        data: { ...this.fields(input), tenantId, categoryId: input.categoryId, position: (last._max.position ?? -1) + 1, updatedById: staffId },
      });
      return { id: d.id };
    });
  }

  update(tenantId: string, staffId: string, id: string, input: ProductInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.dish.findUnique({ where: { id }, select: { categoryId: true } });
      if (!current) return null;
      await this.assertCategory(tx, input.categoryId);
      await this.assertCodeFree(tx, input.code ?? null, id);
      let position: number | undefined;
      if (current.categoryId !== input.categoryId) {
        const last = await tx.dish.aggregate({ where: { categoryId: input.categoryId }, _max: { position: true } });
        position = (last._max.position ?? -1) + 1;
      }
      await tx.dish.update({ where: { id }, data: { ...this.fields(input), categoryId: input.categoryId, position, updatedById: staffId } });
      return { id };
    });
  }

  setAvailable(tenantId: string, staffId: string, id: string, available: boolean) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const r = await tx.dish.updateMany({ where: { id }, data: { available, updatedById: staffId } });
      return r.count === 1 ? { id, available } : null;
    });
  }

  /** Grava o URL do ficheiro novo e devolve o antigo (para o apagar do armazenamento). */
  setMedia(tenantId: string, staffId: string, id: string, media: Pick<StoredMedia, 'slot' | 'url'> | { slot: StoredMedia['slot']; url: null }) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const d = await tx.dish.findUnique({ where: { id } });
      if (!d) return null;
      const previous = d[media.slot];
      const extra = media.slot === 'videoUrl' ? { videoHlsUrl: null } : {};
      await tx.dish.update({ where: { id }, data: { [media.slot]: media.url, ...extra, updatedById: staffId } });
      return { previous };
    });
  }

  createCategory(tenantId: string, name: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const exists = await tx.category.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } });
      if (exists) throw new ProductRuleError('Já existe uma categoria com esse nome.');
      const last = await tx.category.aggregate({ _max: { position: true } });
      const c = await tx.category.create({ data: { tenantId, name, position: (last._max.position ?? -1) + 1 } });
      return { id: c.id, name: c.name, count: 0 };
    });
  }

  private fields(i: ProductInput) {
    return {
      name: i.name, description: i.description, code: i.code ?? null, prepMinutes: i.prepMinutes ?? null, price: i.price, vatRate: i.vatRate,
      allergens: i.allergens, optionGroups: i.optionGroups, available: i.available, showInMenu: i.showInMenu, showInPos: i.showInPos,
    };
  }

  private async assertCategory(tx: Tx, categoryId: string) {
    // O RLS garante que só se vê categorias deste restaurante.
    if (!(await tx.category.findUnique({ where: { id: categoryId }, select: { id: true } }))) throw new ProductRuleError('Categoria não encontrada.');
  }

  private async assertCodeFree(tx: Tx, code: string | null, exceptId: string | null) {
    if (!code) return;
    const other = await tx.dish.findFirst({ where: { code: { equals: code, mode: 'insensitive' }, NOT: exceptId ? { id: exceptId } : undefined }, select: { name: true } });
    if (other) throw new ProductRuleError(`O código ${code} já é usado por "${other.name}".`);
  }
}
