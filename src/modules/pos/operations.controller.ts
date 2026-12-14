import { BadRequestException, Controller, ForbiddenException, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { assertManager } from '../catalog/presentation/products.controller';
import { CurrentStaff, StaffGuard } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { DAY, localDayStart } from '../reports/dashboard.queries';
import { ReportsQueries } from '../reports/reports.queries';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant-directory';
import { dayStartOf, OperationsQueries } from './operations.queries';

const CASH_ROLES = new Set(['OWNER', 'MANAGER', 'CASHIER']);
/** Um relatório cobre no máximo um ano */
const MAX_DAYS = 366;

function day(date: string | undefined) {
  try {
    return dayStartOf(date);
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
}

/** Pedidos de todas as mesas e caixa do dia. */
@Controller('pos')
@UseGuards(StaffGuard)
export class OperationsController {
  constructor(@Inject(OperationsQueries) private readonly queries: OperationsQueries) {}

  @Get('orders')
  orders(@Query('view') view: string | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    if (s.role === 'KITCHEN') throw new ForbiddenException('Sem acesso ao POS.');
    const v = view ?? 'active';
    if (v !== 'active' && v !== 'today') throw new BadRequestException('Vista inválida (active ou today).');
    return this.queries.orders(t.id, v);
  }

  /** Fecho de caixa: só quem cobra (caixa, gerente, dono). */
  @Get('cash')
  cash(@Query('date') date: string | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    if (!CASH_ROLES.has(s.role)) throw new ForbiddenException('A caixa é só para quem cobra.');
    const start = day(date);
    if (start > localDayStart(Date.now())) throw new BadRequestException('Essa data ainda não chegou.');
    return this.queries.cash(t.id, start);
  }
}

/** Relatórios de vendas por intervalo de dias. Só o dono e o gerente. */
@Controller('admin/reports')
@UseGuards(StaffGuard)
export class ReportsController {
  constructor(@Inject(ReportsQueries) private readonly queries: ReportsQueries) {}

  @Get()
  range(@Query('from') from: string | undefined, @Query('to') to: string | undefined, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    assertManager(s);
    const end = day(to);
    const start = from ? day(from) : end - 6 * DAY;
    if (start > end) throw new BadRequestException('A data inicial é depois da final.');
    if ((end - start) / DAY + 1 > MAX_DAYS) throw new BadRequestException('Escolha no máximo um ano.');
    return this.queries.range(t.id, start, end);
  }
}
