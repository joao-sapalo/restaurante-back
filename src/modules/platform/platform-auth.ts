import { CanActivate, createParamDecorator, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { TokenService, type PlatformClaims } from '../identity/token.service';

declare module 'express' {
  interface Request { platformUser?: PlatformClaims }
}

/** Exige o token do portal (Authorization: Bearer). Os tokens da equipa dos restaurantes não passam aqui. */
@Injectable()
export class PlatformGuard implements CanActivate {
  constructor(@Inject(TokenService) private readonly tokens: TokenService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const auth = req.headers.authorization ?? '';
    const claims = auth.startsWith('Bearer ') ? this.tokens.verifyPlatform(auth.slice(7)) : null;
    if (!claims) throw new UnauthorizedException('Sessão do portal inválida ou expirada.');
    req.platformUser = claims;
    return true;
  }
}

export const CurrentPlatformUser = createParamDecorator((_: unknown, ctx: ExecutionContext): PlatformClaims => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.platformUser) throw new Error('PlatformGuard não correu para esta rota.');
  return req.platformUser;
});

export function assertAdmin(u: PlatformClaims) {
  if (u.role !== 'ADMIN') throw new ForbiddenException('Só a equipa da plataforma pode fazer isto.');
}

/** Filtro Prisma: o revendedor só vê os restaurantes da sua marca. */
export function brandScope(u: PlatformClaims): { brandId?: string } {
  return u.role === 'ADMIN' ? {} : { brandId: u.bid ?? '00000000-0000-0000-0000-000000000000' };
}
