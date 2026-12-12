import { Inject, Injectable, NestMiddleware, NotFoundException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

export interface TenantContext { id: string; slug: string; name: string; themeId: string; currency: string; brand: { slug: string; name: string; tokens: unknown } | null }
declare module 'express' {
  interface Request { tenant?: TenantContext }
}

/**
 * Resolve o restaurante de cada pedido HTTP.
 * Em desenvolvimento vem do header x-tenant; em produção virá do host ({slug}.mesaviva.app ou domínio próprio).
 */
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  private readonly cache = new Map<string, { value: TenantContext; expires: number }>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async use(req: Request, _res: Response, next: NextFunction) {
    const slug = String(req.headers['x-tenant'] ?? 'demo').toLowerCase();
    const hit = this.cache.get(slug);
    if (hit && hit.expires > Date.now()) {
      req.tenant = hit.value;
      return next();
    }
    const t = await this.prisma.tenant.findUnique({ where: { slug }, include: { brand: true } });
    if (!t) return next(new NotFoundException(`Restaurante não encontrado: ${slug}`));
    const value = { id: t.id, slug: t.slug, name: t.name, themeId: t.themeId, currency: t.currency, brand: t.brand ? { slug: t.brand.slug, name: t.brand.name, tokens: t.brand.tokens } : null };
    this.cache.set(slug, { value, expires: Date.now() + 60_000 });
    req.tenant = value;
    next();
  }
}
