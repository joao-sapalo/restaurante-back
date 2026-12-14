import { BadRequestException, Controller, Get, Inject, NotFoundException, Query } from '@nestjs/common';
import { CurrentTenant } from './current-tenant.decorator';
import { TenantDirectory, type TenantContext } from './tenant-directory';
import { isOpenAt } from '../settings/opening-hours';

/** Dados públicos do restaurante: nome, moeda, marca (cores, fonte), logótipo e se aceita pedidos agora (horário). */
@Controller('tenant')
export class TenantController {
  @Get()
  get(@CurrentTenant() t: TenantContext) {
    return { slug: t.slug, name: t.name, currency: t.currency, brand: t.brand, logoUrl: t.logoUrl, orderingOpen: isOpenAt(t.openingHours), defaultPayment: t.defaultPayment, showcase: t.showcase };
  }
}

/** Endereço → restaurante. Usado pelos frontends em produção (sabores.marcax.ao → sabores). */
@Controller('resolve')
export class ResolveController {
  constructor(@Inject(TenantDirectory) private readonly directory: TenantDirectory) {}

  @Get()
  async resolve(@Query('host') host?: string) {
    if (!host || host.length > 253) throw new BadRequestException('Indique o endereço (host).');
    const slug = await this.directory.slugForHost(host);
    if (!slug) throw new NotFoundException('Nenhum restaurante neste endereço.');
    return { slug };
  }
}
