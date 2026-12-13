import { BadRequestException, Body, Controller, HttpException, HttpStatus, Inject, Ip, Post, UnauthorizedException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { verifyPin } from './pin-hasher';
import { TokenService } from './token.service';

const PinBody = z.object({ pin: z.string().regex(/^\d{4,6}$/) });
const MAX_FAILURES = 5;
const LOCK_MS = 5 * 60_000;

@Controller('auth')
export class AuthController {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) private readonly tokens: TokenService,
  ) {}

  /** Entrada rápida no POS por PIN. 5 falhas seguidas bloqueiam o dispositivo 5 minutos. */
  @Post('pin')
  async pin(@Body() body: unknown, @CurrentTenant() tenant: TenantContext, @Ip() ip: string) {
    const parsed = PinBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException('PIN inválido.');

    const key = `${tenant.id}:${ip}`;
    const f = this.failures.get(key);
    if (f && f.count >= MAX_FAILURES && f.until > Date.now()) {
      throw new HttpException('Demasiadas tentativas. Aguarde alguns minutos.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const staff = await this.prisma.withTenant(tenant.id, (tx) => tx.staffUser.findMany({ where: { active: true } }));
    for (const s of staff) {
      if (await verifyPin(parsed.data.pin, s.pinHash)) {
        this.failures.delete(key);
        await this.prisma.withTenant(tenant.id, (tx) => tx.staffUser.update({ where: { id: s.id }, data: { lastLoginAt: new Date() } }));
        const token = this.tokens.sign({ sub: s.id, tid: tenant.id, name: s.name, role: s.role });
        return { token, staff: { id: s.id, name: s.name, role: s.role } };
      }
    }
    const count = f && f.until > Date.now() ? f.count + 1 : 1;
    this.failures.set(key, { count, until: Date.now() + LOCK_MS });
    throw new UnauthorizedException('PIN incorrecto.');
  }
}
