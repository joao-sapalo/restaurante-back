import { Controller, Get } from '@nestjs/common';
import { CurrentTenant } from './current-tenant.decorator';
import type { TenantContext } from './tenant.middleware';

/** Dados públicos do restaurante: nome e tema escolhido (o frontend carrega esse tema). */
@Controller('tenant')
export class TenantController {
  @Get()
  get(@CurrentTenant() t: TenantContext) {
    return { slug: t.slug, name: t.name, themeId: t.themeId, currency: t.currency, brand: t.brand };
  }
}
