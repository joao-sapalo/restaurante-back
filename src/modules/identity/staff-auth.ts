import { CanActivate, createParamDecorator, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { TokenService, type StaffClaims } from './token.service';

declare module 'express' {
  interface Request { staff?: StaffClaims }
}

/** Estado de cada pessoa (activa? função?), guardado 15 s para não ir à base de dados em todos os pedidos. */
const known = new Map<string, { active: boolean; role: StaffClaims['role']; until: number }>();
const TTL_MS = 15_000;

/** Chamar quando alguém é bloqueado, muda de função ou de PIN: o próximo pedido volta a confirmar. */
export function forgetStaff(id: string) {
  known.delete(id);
}

/**
 * Exige "Authorization: Bearer <token>" de um membro da equipa DESTE restaurante,
 * que continue activo e com a mesma função que tinha quando entrou.
 * Assim, bloquear alguém (ou mudar-lhe a função) termina a sessão dele logo, sem esperar que o token expire.
 */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const auth = req.headers.authorization ?? '';
    const claims = auth.startsWith('Bearer ') ? this.tokens.verify(auth.slice(7)) : null;
    if (!claims || !req.tenant || claims.tid !== req.tenant.id) throw new UnauthorizedException('Sessão inválida ou expirada.');

    let state = known.get(claims.sub);
    if (!state || state.until < Date.now()) {
      const row = await this.prisma.withTenant(claims.tid, (tx) => tx.staffUser.findUnique({ where: { id: claims.sub }, select: { active: true, role: true, platformUserId: true } }));
      let active = !!row?.active;
      // Entrada de um administrador da plataforma: só vale enquanto a conta do administrador for ADMIN e activa
      if (active && row?.platformUserId) {
        const admin = await this.prisma.platformUser.findUnique({ where: { id: row.platformUserId }, select: { active: true, role: true } });
        active = !!admin?.active && admin.role === 'ADMIN';
      }
      state = { active, role: row?.role ?? claims.role, until: Date.now() + TTL_MS };
      known.set(claims.sub, state);
    }
    if (!state.active || state.role !== claims.role) throw new UnauthorizedException('Sessão terminada. Entre de novo.');

    req.staff = claims;
    return true;
  }
}

export const CurrentStaff = createParamDecorator((_: unknown, ctx: ExecutionContext): StaffClaims => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.staff) throw new Error('StaffGuard não correu para esta rota.');
  return req.staff;
});
