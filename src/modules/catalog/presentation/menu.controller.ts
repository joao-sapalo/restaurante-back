import { Controller, Get, Inject } from '@nestjs/common';
import { PrismaMenu } from '../infrastructure/prisma-menu';
import { CurrentTenant } from '../../tenancy/current-tenant.decorator';
import type { TenantContext } from '../../tenancy/tenant.middleware';

@Controller('menu')
export class MenuController {
  constructor(@Inject(PrismaMenu) private readonly menu: PrismaMenu) {}

  @Get()
  get(@CurrentTenant() tenant: TenantContext) {
    return this.menu.getMenu(tenant.id);
  }
}
