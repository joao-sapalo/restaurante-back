import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService, type Tx } from '../../infrastructure/prisma/prisma.service';
import { hashPin } from '../identity/pin-hasher';
import { kitchenCode, sha256, tableToken, tempPassword } from '../identity/secrets';
import type { PlatformClaims } from '../identity/token.service';
import { RESERVED_SLUGS, tableUrl, TenantDirectory } from '../tenancy/tenant-directory';
import { brandScope } from './platform-auth';

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
export const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : null));

export const NewTenantBody = z.object({
  brandId: z.string().uuid().optional(),
  name: z.string().trim().min(2, 'Indique o nome do restaurante.').max(80),
  slug: z.string().trim().toLowerCase().regex(SLUG_RE, 'Endereço: 3 a 40 letras minúsculas, números ou hífens.'),
  plan: z.enum(['ESSENCIAL', 'PROFISSIONAL', 'PREMIUM']).default('ESSENCIAL'),
  nif: optionalText(20),
  contactName: z.string().trim().min(2, 'Indique o nome do responsável.').max(80),
  contactPhone: optionalText(30),
  /** E-mail do dono: é também o e-mail com que ele entra na caixa */
  contactEmail: z.string().trim().toLowerCase().email('Indique o e-mail do dono (é com ele que entra no sistema).').max(120),
  tables: z.number().int().min(0).max(100).default(10),
  sampleMenu: z.boolean().default(false),
});
export type NewTenant = z.infer<typeof NewTenantBody>;

/** Mesas novas numa grelha de 6 colunas, para a planta da sala começar arrumada. */
function gridSlot(i: number) {
  const col = i % 6;
  const row = Math.floor(i / 6);
  return { posX: 40 + col * 180, posY: 40 + row * 180, width: 132, height: 132 };
}

/** Menu de exemplo (para o dono ver como fica e depois editar). Preços em cêntimos de Kz. */
const SAMPLE_MENU: Record<string, Array<{ name: string; description: string; price: number; allergens?: string[]; prepMinutes?: number }>> = {
  Pratos: [
    { name: 'Muamba de Galinha', description: 'Galinha em molho de dendém com quiabos, servida com funge.', price: 850000, prepMinutes: 20 },
    { name: 'Calulu de Peixe', description: 'Peixe seco e fresco com legumes e óleo de palma.', price: 920000, allergens: ['peixe'], prepMinutes: 25 },
  ],
  Bebidas: [
    { name: 'Água 500 ml', description: '', price: 80000 },
    { name: 'Refrigerante', description: 'Lata 330 ml.', price: 120000 },
  ],
};

export interface Credentials {
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  kitchenCode: string;
}

/**
 * Cria e mantém restaurantes a partir do portal.
 * Tudo numa só transacção: se alguma coisa falhar, não fica um restaurante a meio.
 * Os segredos (palavra-passe temporária do dono, código da cozinha) só aparecem na resposta, uma vez; na base fica só o hash.
 */
@Injectable()
export class ProvisioningService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
  ) {}

  async create(input: NewTenant, actor: PlatformClaims) {
    const brandId = actor.role === 'ADMIN' ? input.brandId : actor.bid;
    if (!brandId) throw new BadRequestException('Escolha a marca do restaurante.');
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId } });
    if (!brand) throw new BadRequestException('Marca não encontrada.');
    if (RESERVED_SLUGS.has(input.slug)) throw new ConflictException('Este endereço está reservado. Escolha outro.');
    if (await this.prisma.tenant.findUnique({ where: { slug: input.slug }, select: { id: true } })) {
      throw new ConflictException('Este endereço já está a ser usado por outro restaurante.');
    }

    await this.assertEmailFree(input.contactEmail);
    const password = tempPassword();
    const code = kitchenCode();
    const ownerName = input.contactName;
    const tokens = Array.from({ length: input.tables }, tableToken);

    const tenant = await this.prisma.$transaction(async (tx) => {
      const t = await tx.tenant.create({
        data: {
          slug: input.slug, name: input.name, brandId, plan: input.plan, nif: input.nif,
          contactName: input.contactName, contactPhone: input.contactPhone, contactEmail: input.contactEmail,
          kitchenTokenHash: sha256(code),
        },
      });
      // A partir daqui, o RLS só deixa escrever dados deste restaurante
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${t.id}, true)`;
      await tx.staffUser.create({ data: { tenantId: t.id, name: ownerName, email: input.contactEmail, role: 'OWNER', passwordHash: await hashPin(password) } });
      if (tokens.length) {
        await tx.diningTable.createMany({
          data: tokens.map((token, i) => ({ tenantId: t.id, number: i + 1, label: `Mesa ${i + 1}`, token, ...gridSlot(i) })),
        });
      }
      if (input.sampleMenu) await this.addSampleMenu(tx, t.id);
      return t;
    }).catch(emailTaken);

    const urlBase = { slug: tenant.slug, domain: null, brand: { domain: brand.domain } };
    return {
      tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name },
      credentials: { ownerName, ownerEmail: input.contactEmail, ownerPassword: password, kitchenCode: code } satisfies Credentials,
      tables: tokens.map((token, i) => ({ label: `Mesa ${i + 1}`, url: tableUrl(urlBase, token) })),
    };
  }

  private async addSampleMenu(tx: Tx, tenantId: string) {
    let pos = 0;
    for (const [name, dishes] of Object.entries(SAMPLE_MENU)) {
      const c = await tx.category.create({ data: { tenantId, name, position: pos++ } });
      await tx.dish.createMany({
        data: dishes.map((d, i) => ({
          tenantId, categoryId: c.id, position: i, name: d.name, description: d.description, price: d.price,
          allergens: d.allergens ?? [], prepMinutes: d.prepMinutes, code: `${name.slice(0, 2).toUpperCase()}-${String(i + 1).padStart(3, '0')}`,
        })),
      });
    }
  }

  /** Restaurante dentro do alcance de quem pede (o revendedor só toca na sua marca). */
  async find(id: string, actor: PlatformClaims) {
    // Sem id, o Prisma ignoraria o filtro e devolveria um restaurante qualquer
    if (!id) throw new NotFoundException('Restaurante não encontrado.');
    const t = await this.prisma.tenant.findFirst({ where: { id, ...brandScope(actor) }, include: { brand: true } });
    if (!t) throw new NotFoundException('Restaurante não encontrado.');
    return t;
  }

  /**
   * Nova palavra-passe temporária do dono. Se o dono ainda não tinha e-mail (restaurantes do tempo dos PIN),
   * usa o e-mail indicado ou o de contacto do restaurante.
   */
  async resetOwnerPassword(id: string, email: string | null, actor: PlatformClaims) {
    const t = await this.find(id, actor);
    const password = tempPassword();
    const passwordHash = await hashPin(password);
    return this.prisma
      .withTenant(t.id, async (tx) => {
        const owner = await tx.staffUser.findFirst({ where: { role: 'OWNER', platformUserId: null }, orderBy: { createdAt: 'asc' } });
        const ownerEmail = email ?? owner?.email ?? t.contactEmail;
        if (!ownerEmail) throw new BadRequestException('Indique o e-mail do dono.');
        if (ownerEmail !== owner?.email) await this.assertEmailFree(ownerEmail);
        const name = owner?.name ?? t.contactName ?? 'Dono';
        if (owner) await tx.staffUser.update({ where: { id: owner.id }, data: { email: ownerEmail, passwordHash, active: true } });
        else await tx.staffUser.create({ data: { tenantId: t.id, name, email: ownerEmail, role: 'OWNER', passwordHash } });
        return { ownerName: name, ownerEmail, ownerPassword: password };
      })
      .catch(emailTaken);
  }

  /** Um e-mail de uma conta do portal não pode ser o de alguém da equipa (o login daria prioridade ao portal). */
  private async assertEmailFree(email: string) {
    if (await this.prisma.platformUser.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictException('Este e-mail já está a ser usado.');
    }
  }

  /** Novo código da cozinha: os ecrãs já emparelhados têm de voltar a entrar com o código novo. */
  async resetKitchenCode(id: string, actor: PlatformClaims) {
    const t = await this.find(id, actor);
    const code = kitchenCode();
    await this.prisma.tenant.update({ where: { id: t.id }, data: { kitchenTokenHash: sha256(code) } });
    return { kitchenCode: code };
  }

  async addTables(id: string, count: number, actor: PlatformClaims) {
    const t = await this.find(id, actor);
    return this.prisma.withTenant(t.id, async (tx) => {
      const last = await tx.diningTable.aggregate({ where: { active: true }, _max: { number: true }, _count: true });
      const start = last._max.number ?? 0;
      const rows = Array.from({ length: count }, (_, i) => ({
        tenantId: t.id, number: start + i + 1, label: `Mesa ${start + i + 1}`, token: tableToken(), ...gridSlot(last._count + i),
      }));
      await tx.diningTable.createMany({ data: rows });
      return { added: rows.length };
    });
  }

  async setStatus(id: string, suspend: boolean, reason: string | null, actor: PlatformClaims) {
    const t = await this.find(id, actor);
    await this.prisma.tenant.update({
      where: { id: t.id },
      data: suspend ? { status: 'SUSPENDED', suspendedAt: new Date(), suspendReason: reason } : { status: 'ACTIVE', suspendedAt: null, suspendReason: null },
    });
    this.directory.invalidate(t.slug);
    return { status: suspend ? 'SUSPENDED' : 'ACTIVE' };
  }
}

/** O e-mail de entrada é único em toda a plataforma. */
function emailTaken(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Este e-mail já está a ser usado por outra pessoa.');
  throw e;
}
