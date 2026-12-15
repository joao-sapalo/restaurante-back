import { BadRequestException, Body, ConflictException, Controller, Get, Inject, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { PlatformClaims } from '../identity/token.service';
import { tableUrl, TenantDirectory } from '../tenancy/tenant-directory';
import { brandScope, CurrentPlatformUser, PlatformGuard } from './platform-auth';
import { DOMAIN_RE, NewTenantBody, ProvisioningService } from './provisioning.service';

const UpdateBody = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  plan: z.enum(['ESSENCIAL', 'PROFISSIONAL', 'PREMIUM']).optional(),
  nif: z.string().trim().max(20).nullable().optional(),
  contactName: z.string().trim().min(2).max(80).optional(),
  contactPhone: z.string().trim().max(30).nullable().optional(),
  contactEmail: z.string().trim().toLowerCase().email('Email inválido.').max(120).nullable().optional().or(z.literal('').transform(() => null)),
  domain: z.string().trim().toLowerCase().regex(DOMAIN_RE, 'Domínio inválido (ex.: menu.restaurante.ao).').nullable().optional().or(z.literal('').transform(() => null)),
});
const SuspendBody = z.object({ reason: z.string().trim().max(200).optional() });
const OwnerPasswordBody = z.object({ email: z.string().trim().toLowerCase().email('E-mail inválido.').max(120).optional() });
const TablesBody = z.object({ count: z.number().int().min(1).max(50) });

const parse = <S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> => {
  const p = schema.safeParse(body);
  if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Dados inválidos.');
  return p.data;
};
const DAY = 86_400_000;

/** Restaurantes no portal. O revendedor só vê e gere os da sua marca; a plataforma vê todos. */
@Controller('platform/tenants')
@UseGuards(PlatformGuard)
export class PlatformTenantsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ProvisioningService) private readonly provisioning: ProvisioningService,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
  ) {}

  @Get()
  async list(@CurrentPlatformUser() u: PlatformClaims, @Query('q') q?: string) {
    const search = q?.trim().slice(0, 60);
    const tenants = await this.prisma.tenant.findMany({
      where: { ...brandScope(u), ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { slug: { contains: search.toLowerCase() } }] } : {}) },
      include: { brand: { select: { id: true, name: true, slug: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const since = new Date(Date.now() - 30 * DAY);
    // Actividade dos últimos 30 dias, lida restaurante a restaurante (o RLS não deixa ler vários de uma vez)
    const stats = await Promise.all(
      tenants.map((t) =>
        this.prisma.withTenant(t.id, async (tx) => {
          const [tables, orders, last, sales] = await Promise.all([
            tx.diningTable.count({ where: { active: true } }),
            tx.order.count({ where: { createdAt: { gte: since }, status: { notIn: ['CANCELLED', 'PENDING_CONFIRMATION'] } } }),
            tx.order.findFirst({ orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
            tx.payment.aggregate({ where: { createdAt: { gte: since } }, _sum: { amount: true } }),
          ]);
          return { tables, orders30d: orders, lastOrderAt: last?.createdAt ?? null, sales30d: sales._sum.amount ?? 0 };
        }),
      ),
    );
    return tenants.map((t, i) => ({
      id: t.id, slug: t.slug, name: t.name, status: t.status, plan: t.plan, createdAt: t.createdAt, suspendedAt: t.suspendedAt,
      contactName: t.contactName, contactPhone: t.contactPhone, brand: t.brand, ...stats[i],
    }));
  }

  @Post()
  create(@Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.create(parse(NewTenantBody, body), u);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentPlatformUser() u: PlatformClaims) {
    const t = await this.provisioning.find(id, u);
    const { tables, staff } = await this.prisma.withTenant(t.id, async (tx) => ({
      tables: await tx.diningTable.findMany({ where: { active: true }, orderBy: [{ zone: 'asc' }, { number: 'asc' }], select: { id: true, label: true, zone: true, token: true } }),
      staff: await tx.staffUser.findMany({ where: { platformUserId: null }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, email: true, role: true, active: true } }),
    }));
    return {
      id: t.id, slug: t.slug, name: t.name, status: t.status, plan: t.plan, createdAt: t.createdAt,
      suspendedAt: t.suspendedAt, suspendReason: t.suspendReason, domain: t.domain, nif: t.nif,
      contactName: t.contactName, contactPhone: t.contactPhone, contactEmail: t.contactEmail,
      kitchenPaired: Boolean(t.kitchenTokenHash),
      brand: t.brand ? { id: t.brand.id, name: t.brand.name, slug: t.brand.slug, domain: t.brand.domain } : null,
      menuHost: t.domain ?? (t.brand?.domain ? `${t.slug}.${t.brand.domain}` : null),
      tables: tables.map((m) => ({ id: m.id, label: m.label, zone: m.zone, url: tableUrl(t, m.token) })),
      staff,
    };
  }

  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    const data = parse(UpdateBody, body);
    const t = await this.provisioning.find(id, u);
    if (data.domain) {
      const taken = await this.prisma.tenant.findFirst({ where: { domain: data.domain, NOT: { id: t.id } }, select: { id: true } });
      if (taken) throw new ConflictException('Este domínio já está ligado a outro restaurante.');
    }
    await this.prisma.tenant.update({ where: { id: t.id }, data });
    this.directory.invalidate(t.slug);
    return { ok: true };
  }

  @Post(':id/suspend')
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.setStatus(id, true, parse(SuspendBody, body ?? {}).reason || null, u);
  }

  @Post(':id/reactivate')
  reactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.setStatus(id, false, null, u);
  }

  /** Nova palavra-passe temporária do dono (e, se faltar, o e-mail com que ele entra). */
  @Post(':id/owner-password')
  ownerPassword(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.resetOwnerPassword(id, parse(OwnerPasswordBody, body ?? {}).email ?? null, u);
  }

  @Post(':id/kitchen-code')
  kitchenCode(@Param('id', ParseUUIDPipe) id: string, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.resetKitchenCode(id, u);
  }

  @Post(':id/tables')
  addTables(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    return this.provisioning.addTables(id, parse(TablesBody, body).count, u);
  }
}
