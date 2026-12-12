import { BadRequestException, Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { CurrentStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { assertManager } from '../catalog/presentation/products.controller';
import { DashboardQueries, type Period } from './dashboard.queries';

@Controller('admin')
@UseGuards(StaffGuard)
export class DashboardController {
  constructor(@Inject(DashboardQueries) private readonly queries: DashboardQueries) {}

  @Get('dashboard')
  overview(@Query('period') period: string | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const p = (period ?? 'day') as Period;
    if (!['day', 'week', 'month'].includes(p)) throw new BadRequestException('Período inválido (day, week ou month).');
    return this.queries.overview(t.id, p);
  }
}
