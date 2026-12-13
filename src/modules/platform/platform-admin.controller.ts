import { BadRequestException, Body, ConflictException, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { hashPin } from '../identity/pin-hasher';
import { tempPassword } from '../identity/secrets';
import type { PlatformClaims } from '../identity/token.service';
import { TenantDirectory } from '../tenancy/tenant-directory';
import { assertAdmin, CurrentPlatformUser, PlatformGuard } from './platform-auth';
import { DOMAIN_RE } from './provisioning.service';

const BrandBody = z.object({
  domain: z.string().trim().toLowerCase().regex(DOMAIN_RE, 'Domínio inválido (ex.: marcax.ao).').nullable().or(z.literal('').transform(() => null)),
});
const UserBody = z.object({
  email: z.string().trim().toLowerCase().email('Email inválido.').max(120),
  name: z.string().trim().min(2, 'Indique o nome.').max(80),
  role: z.enum(['ADMIN', 'RESELLER']),
  brandId: z.string().uuid().optional(),
});
const UserPatch = z.object({ active: z.boolean() });

const parse = <S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> => {
  const p = schema.safeParse(body);
  if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Dados inválidos.');
  return p.data;
};

/** Marcas (as 9 identidades) e contas do portal. */
@Controller('platform')
@UseGuards(PlatformGuard)
export class PlatformAdminController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
  ) {}

  /** O revendedor vê só a sua marca; a plataforma vê as 9. */
  @Get('brands')
  async brands(@CurrentPlatformUser() u: PlatformClaims) {
    const rows = await this.prisma.brand.findMany({
      where: u.role === 'ADMIN' ? {} : { id: u.bid ?? undefined },
      orderBy: { name: 'asc' },
      include: { _count: { select: { tenants: true, users: true } } },
    });
    return rows.map((b) => {
      const tokens = b.tokens as { primary?: string; onPrimary?: string; glyph?: string };
      return { id: b.id, slug: b.slug, name: b.name, domain: b.domain, primary: tokens.primary ?? '#1C1917', onPrimary: tokens.onPrimary ?? '#FFFFFF', glyph: tokens.glyph ?? '', tenants: b._count.tenants, users: b._count.users };
    });
  }

  @Patch('brands/:id')
  async updateBrand(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    assertAdmin(u);
    const { domain } = parse(BrandBody, body);
    if (domain && (await this.prisma.brand.findFirst({ where: { domain, NOT: { id } }, select: { id: true } }))) {
      throw new ConflictException('Este domínio já pertence a outra marca.');
    }
    const r = await this.prisma.brand.updateMany({ where: { id }, data: { domain } });
    if (r.count !== 1) throw new NotFoundException('Marca não encontrada.');
    this.directory.invalidate();
    return { ok: true };
  }

  @Get('users')
  async users(@CurrentPlatformUser() u: PlatformClaims) {
    assertAdmin(u);
    const rows = await this.prisma.platformUser.findMany({ orderBy: [{ role: 'asc' }, { name: 'asc' }], include: { brand: { select: { name: true } } } });
    return rows.map((r) => ({ id: r.id, email: r.email, name: r.name, role: r.role, brandId: r.brandId, brandName: r.brand?.name ?? null, active: r.active, lastLoginAt: r.lastLoginAt }));
  }

  /** Cria uma conta e devolve a palavra-passe temporária UMA vez (a pessoa muda-a depois de entrar). */
  @Post('users')
  async createUser(@Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    assertAdmin(u);
    const data = parse(UserBody, body);
    if (data.role === 'RESELLER' && !data.brandId) throw new BadRequestException('Escolha a marca do revendedor.');
    if (await this.prisma.platformUser.findUnique({ where: { email: data.email }, select: { id: true } })) {
      throw new ConflictException('Já existe uma conta com este email.');
    }
    const password = tempPassword();
    const user = await this.prisma.platformUser.create({
      data: { email: data.email, name: data.name, role: data.role, brandId: data.role === 'RESELLER' ? data.brandId : null, passwordHash: await hashPin(password) },
    });
    return { id: user.id, email: user.email, tempPassword: password };
  }

  @Patch('users/:id')
  async updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    assertAdmin(u);
    const { active } = parse(UserPatch, body);
    if (id === u.sub && !active) throw new BadRequestException('Não pode desactivar a sua própria conta.');
    const r = await this.prisma.platformUser.updateMany({ where: { id }, data: { active } });
    if (r.count !== 1) throw new NotFoundException('Conta não encontrada.');
    return { ok: true };
  }

  @Post('users/:id/reset-password')
  async resetPassword(@Param('id', ParseUUIDPipe) id: string, @CurrentPlatformUser() u: PlatformClaims) {
    assertAdmin(u);
    const password = tempPassword();
    const r = await this.prisma.platformUser.updateMany({ where: { id }, data: { passwordHash: await hashPin(password) } });
    if (r.count !== 1) throw new NotFoundException('Conta não encontrada.');
    return { tempPassword: password };
  }
}
