import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

const MAX_FAILURES = 10;
const WINDOW_MS = 60_000;

/**
 * Autoriza ecrãs da cozinha emparelhados com o código do restaurante (header x-kitchen-token).
 * Provisório: será substituído por login de staff (JWT + papéis) no módulo Identity.
 */
@Injectable()
export class KitchenDeviceGuard implements CanActivate {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = req.ip ?? 'unknown';
    const f = this.failures.get(key);
    if (f && f.resetAt > Date.now() && f.count >= MAX_FAILURES) {
      throw new HttpException('Demasiadas tentativas. Aguarde um minuto.', HttpStatus.TOO_MANY_REQUESTS);
    }

    const token = req.headers['x-kitchen-token'];
    const tenant = req.tenant;
    if (typeof token === 'string' && tenant) {
      const row = await this.prisma.tenant.findUnique({ where: { id: tenant.id }, select: { kitchenTokenHash: true } });
      if (row?.kitchenTokenHash && safeEqual(sha256(token.trim().toUpperCase()), row.kitchenTokenHash)) {
        this.failures.delete(key);
        return true;
      }
    }

    const next = f && f.resetAt > Date.now() ? { count: f.count + 1, resetAt: f.resetAt } : { count: 1, resetAt: Date.now() + WINDOW_MS };
    this.failures.set(key, next);
    throw new UnauthorizedException('Código da cozinha inválido.');
  }
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
