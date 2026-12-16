import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { readShowcase } from '../showcase/showcase-schema';
import { reachable } from '../../infrastructure/dev-network';

export interface TenantContext {
  id: string; slug: string; name: string; currency: string;
  status: 'ACTIVE' | 'SUSPENDED';
  brand: { slug: string; name: string; tokens: unknown } | null;
  logoUrl: string | null;
  /** Horário (JSON validado em settings/opening-hours); null = sempre aberto */
  openingHours: unknown;
  defaultPayment: string;
  serviceRate: number;
  /** Tem montra pública publicada */
  showcase: boolean;
}

/** Endereços que nunca podem ser o slug de um restaurante. */
export const RESERVED_SLUGS = new Set(['www', 'api', 'app', 'admin', 'portal', 'caixa', 'pos', 'cozinha', 'kds', 'menu', 'static', 'media', 'mail', 'suporte', 'ajuda', 'status']);

/**
 * Encontra o restaurante pelo slug ou pelo endereço (host) e guarda-o 60 s em memória.
 * A cache invalida-se quando um restaurante muda (ex.: domínio nas Definições).
 */
@Injectable()
export class TenantDirectory {
  private readonly bySlug = new Map<string, { value: TenantContext | null; expires: number }>();
  private readonly byHost = new Map<string, { slug: string | null; expires: number }>();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async bySlugCached(slug: string): Promise<TenantContext | null> {
    const hit = this.bySlug.get(slug);
    if (hit && hit.expires > Date.now()) return hit.value;
    const t = await this.prisma.tenant.findUnique({ where: { slug }, include: { brand: true } });
    const value: TenantContext | null = t
      ? { id: t.id, slug: t.slug, name: t.name, currency: t.currency, status: t.status, brand: t.brand ? { slug: t.brand.slug, name: t.brand.name, tokens: t.brand.tokens } : null, logoUrl: t.logoUrl, openingHours: t.openingHours, defaultPayment: t.defaultPayment, serviceRate: t.serviceRate, showcase: !!readShowcase(t.showcase)?.enabled }
      : null;
    this.bySlug.set(slug, { value, expires: Date.now() + 60_000 });
    return value;
  }

  /**
   * Host → slug. Por ordem:
   * 1. domínio próprio do restaurante (menu.sabores.ao);
   * 2. {slug}.{domínio da marca} (sabores.marcax.ao);
   * 3. {slug}.{PLATFORM_MENU_DOMAIN} (domínio genérico da plataforma, se configurado).
   */
  async slugForHost(rawHost: string): Promise<string | null> {
    const host = rawHost.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    if (!/^[a-z0-9.-]{1,253}$/.test(host)) return null;
    const hit = this.byHost.get(host);
    if (hit && hit.expires > Date.now()) return hit.slug;

    let slug: string | null = null;
    const own = await this.prisma.tenant.findUnique({ where: { domain: host }, select: { slug: true } });
    if (own) slug = own.slug;
    else {
      const dot = host.indexOf('.');
      const label = dot > 0 ? host.slice(0, dot) : '';
      const rest = dot > 0 ? host.slice(dot + 1) : '';
      if (label && rest && !RESERVED_SLUGS.has(label)) {
        const brand = await this.prisma.brand.findUnique({ where: { domain: rest }, select: { id: true } });
        if (brand) {
          const t = await this.prisma.tenant.findFirst({ where: { slug: label, brandId: brand.id }, select: { slug: true } });
          slug = t?.slug ?? null;
        } else if (process.env.PLATFORM_MENU_DOMAIN && rest === process.env.PLATFORM_MENU_DOMAIN.toLowerCase()) {
          const t = await this.prisma.tenant.findUnique({ where: { slug: label }, select: { slug: true } });
          slug = t?.slug ?? null;
        }
      }
    }
    this.byHost.set(host, { slug, expires: Date.now() + 60_000 });
    return slug;
  }

  invalidate(slug?: string) {
    if (slug) this.bySlug.delete(slug);
    else this.bySlug.clear();
    this.byHost.clear();
  }
}

/**
 * Link público de uma mesa (o que vai no QR).
 * Domínio próprio > subdomínio da marca > domínio genérico > ambiente local (?r=slug).
 */
export function tableUrl(t: { slug: string; domain: string | null; brand: { domain: string | null } | null }, token: string): string {
  if (t.domain) return `https://${t.domain}/t/${token}`;
  if (t.brand?.domain) return `https://${t.slug}.${t.brand.domain}/t/${token}`;
  if (process.env.PLATFORM_MENU_DOMAIN) return `https://${t.slug}.${process.env.PLATFORM_MENU_DOMAIN}/t/${token}`;
  // Desenvolvimento: o IP do computador na rede local, para o QR abrir num telemóvel no mesmo Wi-Fi
  return `${reachable(process.env.MENU_DEV_URL ?? 'http://localhost:3000')}/t/${token}?r=${t.slug}`;
}
