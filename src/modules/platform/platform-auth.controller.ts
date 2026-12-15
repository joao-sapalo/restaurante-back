import { BadRequestException, Body, Controller, Get, HttpException, HttpStatus, Inject, Ip, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { hashPin, verifyPin } from '../identity/pin-hasher';
import { TokenService, type PlatformClaims } from '../identity/token.service';
import { CurrentPlatformUser, PlatformGuard } from './platform-auth';
import { pruneExpired } from '../../shared/prune';

const LoginBody = z.object({ email: z.string().trim().toLowerCase().email().max(120), password: z.string().min(1).max(200) });
const PasswordBody = z.object({ current: z.string().min(1).max(200), next: z.string().min(10, 'A nova palavra-passe precisa de pelo menos 10 caracteres.').max(200) });
const MAX_FAILURES = 8;
const LOCK_MS = 15 * 60_000;
// Hash de uma palavra-passe que não existe: compara-se sempre, para o tempo de resposta não revelar se o email existe.
const DUMMY = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

@Controller('platform/auth')
export class PlatformAuthController {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {
    setInterval(() => pruneExpired(this.failures, (f) => f.until), 60_000).unref();
  }

  @Post('login')
  async login(@Body() body: unknown, @Ip() ip: string) {
    const p = LoginBody.safeParse(body);
    if (!p.success) throw new BadRequestException('Indique o email e a palavra-passe.');
    const keys = [`ip:${ip}`, `email:${p.data.email}`];
    if (keys.some((k) => { const f = this.failures.get(k); return f && f.count >= MAX_FAILURES && f.until > Date.now(); })) {
      throw new HttpException('Demasiadas tentativas. Aguarde 15 minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const user = await this.prisma.platformUser.findUnique({ where: { email: p.data.email }, include: { brand: { select: { name: true } } } });
    const ok = await verifyPin(p.data.password, user?.passwordHash ?? DUMMY).catch(() => false);
    if (!user || !user.active || !ok) {
      for (const k of keys) {
        const f = this.failures.get(k);
        this.failures.set(k, { count: f && f.until > Date.now() ? f.count + 1 : 1, until: Date.now() + LOCK_MS });
      }
      throw new UnauthorizedException('Email ou palavra-passe incorrectos.');
    }
    keys.forEach((k) => this.failures.delete(k));
    await this.prisma.platformUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const token = this.tokens.sign({ kind: 'platform', sub: user.id, name: user.name, role: user.role, bid: user.brandId }, 8 * 3600);
    return { token, user: { id: user.id, name: user.name, email: user.email, role: user.role, brandId: user.brandId, brandName: user.brand?.name ?? null } };
  }

  @Get('me')
  @UseGuards(PlatformGuard)
  async me(@CurrentPlatformUser() u: PlatformClaims) {
    const user = await this.prisma.platformUser.findUnique({ where: { id: u.sub }, include: { brand: { select: { name: true } } } });
    if (!user || !user.active) throw new UnauthorizedException('Conta desactivada.');
    return { id: user.id, name: user.name, email: user.email, role: user.role, brandId: user.brandId, brandName: user.brand?.name ?? null };
  }

  @Post('password')
  @UseGuards(PlatformGuard)
  async changePassword(@Body() body: unknown, @CurrentPlatformUser() u: PlatformClaims) {
    const p = PasswordBody.safeParse(body);
    if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Dados inválidos.');
    const user = await this.prisma.platformUser.findUnique({ where: { id: u.sub } });
    if (!user || !(await verifyPin(p.data.current, user.passwordHash))) throw new BadRequestException('A palavra-passe actual não está certa.');
    await this.prisma.platformUser.update({ where: { id: u.sub }, data: { passwordHash: await hashPin(p.data.next) } });
    return { ok: true };
  }
}
