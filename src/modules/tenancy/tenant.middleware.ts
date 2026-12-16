import { ForbiddenException, Inject, Injectable, NestMiddleware, NotFoundException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { TenantDirectory, type TenantContext } from './tenant-directory';

export type { TenantContext } from './tenant-directory';
declare module 'express' {
  interface Request { tenant?: TenantContext }
}

/**
 * Resolve o restaurante de cada pedido HTTP pelo header x-tenant (slug).
 * Os frontends descobrem o slug pelo endereço (GET /resolve?host=…) ou, em desenvolvimento, pelo ?r=.
 * Um restaurante suspenso deixa de responder (menu, caixa e cozinha); os dados ficam guardados.
 */
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(@Inject(TenantDirectory) private readonly directory: TenantDirectory) {}

  async use(req: Request, _res: Response, next: NextFunction) {
    try {
      // Sem header: em desenvolvimento usa-se o restaurante de demonstração; em produção não há restaurante por omissão
      const slug = String(req.headers['x-tenant'] ?? (process.env.NODE_ENV === 'production' ? '' : 'abt-restaurante')).toLowerCase();
      if (!slug) return next(new NotFoundException('Restaurante não indicado.'));
      const t = await this.directory.bySlugCached(slug);
      if (!t) return next(new NotFoundException(`Restaurante não encontrado: ${slug}`));
      if (t.status === 'SUSPENDED') return next(new ForbiddenException('Este restaurante está suspenso. Contacte o seu fornecedor do sistema.'));
      req.tenant = t;
      next();
    } catch (e) {
      next(e);
    }
  }
}
