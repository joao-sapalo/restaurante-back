import { CanActivate, createParamDecorator, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { TokenService, type StaffClaims } from './token.service';

declare module 'express' {
  interface Request { staff?: StaffClaims }
}

/** Exige "Authorization: Bearer <token>" de um membro da equipa DESTE restaurante. */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(@Inject(TokenService) private readonly tokens: TokenService) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    const auth = req.headers.authorization ?? '';
    const claims = auth.startsWith('Bearer ') ? this.tokens.verify(auth.slice(7)) : null;
    if (!claims || !req.tenant || claims.tid !== req.tenant.id) throw new UnauthorizedException('Sessão inválida ou expirada.');
    req.staff = claims;
    return true;
  }
}

export const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffClaims => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.staff) throw new Error('StaffGuard não correu para esta rota.');
  return req.staff;
});
