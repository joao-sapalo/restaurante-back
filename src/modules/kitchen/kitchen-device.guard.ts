import { CanActivate, ExecutionContext, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { StaffGuard } from '../identity/staff-auth';
import { TokenService } from '../identity/token.service';
import { pruneExpired } from '../../shared/prune';

const MAX_FAILURES = 10;
const WINDOW_MS = 60_000;

const KITCHEN_ROLES = new Set(['KITCHEN', 'OWNER', 'MANAGER']);

/**
 * Autoriza o ecrã da cozinha de duas formas:
 * - sessão de alguém que entrou com e-mail e palavra-passe (cozinha, gerente, dono ou administrador);
 * - aparelho emparelhado com o código da cozinha do restaurante (header x-kitchen-token).
 */
@Injectable()
export class KitchenDeviceGuard implements CanActivate {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  private readonly staffGuard: StaffGuard;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TokenService) tokens: TokenService,
  ) {
    this.staffGuard = new StaffGuard(tokens, prisma);
    setInterval(() => pruneExpired(this.failures, (f) => f.resetAt), 60_000).unref();
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.headers.authorization?.startsWith('Bearer ')) {
      await this.staffGuard.canActivate(ctx); // lança 401 se a sessão não for válida
      if (!KITCHEN_ROLES.has(req.staff!.role)) throw new ForbiddenException('Esta conta não tem acesso ao ecrã da cozinha.');
      return true;
    }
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
