import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpException, HttpStatus, Inject, Ip, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { hashPin, verifyPin } from './pin-hasher';
import { CurrentStaff, forgetStaff, StaffGuard } from './staff-auth';
import { TokenService, type PlatformClaims, type StaffClaims } from './token.service';
import { pruneExpired } from '../../shared/prune';

const LoginBody = z.object({ email: z.string().trim().toLowerCase().email().max(120), password: z.string().min(1).max(200) });
const EnterBody = z.object({ restaurant: z.string().trim().toLowerCase().min(1).max(80) });
export const STAFF_PASSWORD_MIN = 8;
const PasswordBody = z.object({
  current: z.string().min(1).max(200),
  next: z.string().min(STAFF_PASSWORD_MIN, `A nova palavra-passe precisa de pelo menos ${STAFF_PASSWORD_MIN} caracteres.`).max(200),
});
const MAX_FAILURES = 8;
const LOCK_MS = 15 * 60_000;
// Hash de uma palavra-passe que não existe: compara-se sempre, para o tempo de resposta não revelar se o e-mail existe.
const DUMMY = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

type Restaurant = { slug: string; name: string; brand: string | null };

/**
 * Entrada nos painéis (caixa, cozinha) com e-mail e palavra-passe.
 * - Equipa de um restaurante: o e-mail é único em toda a plataforma, por isso não se pede o restaurante.
 * - Administrador geral (conta ADMIN, criada por pnpm superadmin): entra no restaurante como dono.
 *   Escolhe o restaurante depois de entrar; fica com uma "cadeira" própria nesse restaurante,
 *   que não aparece na lista da equipa e deixa de funcionar se a conta do administrador for desactivada.
 */
@Controller('auth')
export class AuthController {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {
    // As tentativas falhadas expiram: limpa-se de minuto a minuto para a memória não crescer
    setInterval(() => pruneExpired(this.failures, (f) => f.until), 60_000).unref();
  }

  @Post('login')
  async login(@Body() body: unknown, @Ip() ip: string) {
    const p = LoginBody.safeParse(body);
    if (!p.success) throw new BadRequestException('Indique o e-mail e a palavra-passe.');
    const { email, password } = p.data;
    const keys = [`ip:${ip}`, `email:${email}`];
    if (keys.some((k) => { const f = this.failures.get(k); return f && f.count >= MAX_FAILURES && f.until > Date.now(); })) {
      throw new HttpException('Demasiadas tentativas. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const ok = () => keys.forEach((k) => this.failures.delete(k));

    // 1) Administrador da plataforma
    const admin = await this.prisma.platformUser.findUnique({ where: { email } });
    if (admin?.active && admin.role === 'ADMIN' && (await verifyPin(password, admin.passwordHash).catch(() => false))) {
      ok();
      await this.prisma.platformUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
      const token = this.tokens.sign({ kind: 'platform', sub: admin.id, name: admin.name, role: 'ADMIN', bid: null }, 12 * 3600);
      return { kind: 'admin' as const, adminToken: token, name: admin.name, restaurants: await this.restaurantList() };
    }

    // 2) Equipa de um restaurante (a política staff_login só mostra a linha deste e-mail)
    const staff = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.login_email', ${email}, true)`;
      return tx.staffUser.findUnique({ where: { email }, include: { tenant: { select: { id: true, slug: true, name: true, status: true } } } });
    });
    const match = await verifyPin(password, staff?.passwordHash ?? DUMMY).catch(() => false);
    if (!staff || !staff.active || !match) {
      for (const k of keys) {
        const f = this.failures.get(k);
        this.failures.set(k, { count: f && f.until > Date.now() ? f.count + 1 : 1, until: Date.now() + LOCK_MS });
      }
      throw new UnauthorizedException('E-mail ou palavra-passe incorrectos.');
    }
    ok();
    if (staff.tenant.status === 'SUSPENDED') throw new ForbiddenException('Este restaurante está suspenso. Contacte o seu fornecedor do sistema.');
    await this.prisma.withTenant(staff.tenantId, (tx) => tx.staffUser.update({ where: { id: staff.id }, data: { lastLoginAt: new Date() } }));
    const token = this.tokens.sign({ sub: staff.id, tid: staff.tenantId, name: staff.name, role: staff.role });
    return {
      kind: 'staff' as const,
      token,
      restaurant: { slug: staff.tenant.slug, name: staff.tenant.name },
      staff: { id: staff.id, name: staff.name, role: staff.role },
    };
  }

  /** Restaurantes em que o administrador pode entrar (para escolher ou trocar). */
  @Get('admin/restaurants')
  async restaurants(@Headers('authorization') auth?: string) {
    await this.adminFrom(auth);
    return this.restaurantList();
  }

  /** O administrador entra num restaurante como dono. */
  @Post('admin/enter')
  async enter(@Body() body: unknown, @Headers('authorization') auth?: string) {
    const admin = await this.adminFrom(auth);
    const p = EnterBody.safeParse(body);
    if (!p.success) throw new BadRequestException('Escolha o restaurante.');
    const t = await this.prisma.tenant.findUnique({ where: { slug: p.data.restaurant }, select: { id: true, slug: true, name: true, status: true } });
    if (!t) throw new BadRequestException('Restaurante não encontrado.');
    if (t.status === 'SUSPENDED') throw new ForbiddenException('Este restaurante está suspenso.');

    const seat = await this.prisma.withTenant(t.id, async (tx) => {
      const found = await tx.staffUser.findFirst({ where: { platformUserId: admin.id } });
      return found
        ? tx.staffUser.update({ where: { id: found.id }, data: { name: admin.name, role: 'OWNER', active: true, lastLoginAt: new Date() } })
        : tx.staffUser.create({ data: { tenantId: t.id, platformUserId: admin.id, name: admin.name, role: 'OWNER', lastLoginAt: new Date() } });
    });
    forgetStaff(seat.id);
    const token = this.tokens.sign({ sub: seat.id, tid: t.id, name: seat.name, role: 'OWNER' });
    return { token, restaurant: { slug: t.slug, name: t.name }, staff: { id: seat.id, name: seat.name, role: seat.role } };
  }

  /** Cada pessoa muda a sua palavra-passe; o administrador geral muda a da sua conta. */
  @Post('password')
  @UseGuards(StaffGuard)
  async changePassword(@Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    const p = PasswordBody.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Dados inválidos.');
    await this.prisma.withTenant(t.id, async (tx) => {
      const me = await tx.staffUser.findUnique({ where: { id: s.sub } });
      if (!me) throw new UnauthorizedException('Sessão inválida.');
      if (me.platformUserId) {
        const admin = await this.prisma.platformUser.findUnique({ where: { id: me.platformUserId } });
        if (!admin || !(await verifyPin(p.data.current, admin.passwordHash))) throw new BadRequestException('A palavra-passe actual não está certa.');
        await this.prisma.platformUser.update({ where: { id: admin.id }, data: { passwordHash: await hashPin(p.data.next) } });
        return;
      }
      if (!me.passwordHash || !(await verifyPin(p.data.current, me.passwordHash))) throw new BadRequestException('A palavra-passe actual não está certa.');
      await tx.staffUser.update({ where: { id: me.id }, data: { passwordHash: await hashPin(p.data.next) } });
    });
    return { ok: true };
  }

  private async adminFrom(auth: string | undefined) {
    const claims: PlatformClaims | null = auth?.startsWith('Bearer ') ? this.tokens.verifyPlatform(auth.slice(7)) : null;
    if (!claims || claims.role !== 'ADMIN') throw new UnauthorizedException('Sessão de administrador inválida ou expirada.');
    const admin = await this.prisma.platformUser.findUnique({ where: { id: claims.sub } });
    if (!admin?.active || admin.role !== 'ADMIN') throw new UnauthorizedException('Conta de administrador desactivada.');
    return admin;
  }

  private async restaurantList(): Promise<Restaurant[]> {
    const rows = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      select: { slug: true, name: true, brand: { select: { name: true } } },
    });
    return rows.map((r) => ({ slug: r.slug, name: r.name, brand: r.brand?.name ?? null }));
  }
}
