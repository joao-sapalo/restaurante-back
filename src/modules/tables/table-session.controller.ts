import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { InProcessEventBus } from '../../infrastructure/events/in-process-event-bus';
import type { DomainEvent } from '../../shared/domain-event';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { RequestBillUseCase, TabNotFoundError, TabRuleError } from '../tabs/application/tab-use-cases';
import { tabTotals } from '../tabs/infrastructure/prisma-tab.repository';

export class WaiterCalledEvent implements DomainEvent {
  readonly name = 'tables.waiter_called';
  constructor(readonly tenantId: string, readonly tableId: string, readonly occurredAt: Date = new Date()) {}
}

/** Um cliente não pode chamar o empregado mais do que uma vez por este intervalo. */
const WAITER_COOLDOWN_MS = 30_000;

type ChosenOption = { group: string; label: string; price: number };
const optionLabels = (raw: unknown) => (Array.isArray(raw) ? (raw as ChosenOption[]).map((o) => o.label) : []);

/**
 * O que o telemóvel do cliente vê e faz na sua mesa, identificado só pelo token do QR.
 * Não precisa de login: quem tem o QR está sentado à mesa (o token é aleatório e o gerente pode renová-lo).
 * Só devolve a conta aberta dessa mesa, nunca dados de outras mesas.
 */
@Controller('tables/:tableToken')
export class TableSessionController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(InProcessEventBus) private readonly bus: InProcessEventBus,
    @Inject(RequestBillUseCase) private readonly requestBill: RequestBillUseCase,
  ) {}

  private async table(tenantId: string, token: string) {
    const table = await this.prisma.withTenant(tenantId, (tx) =>
      tx.diningTable.findFirst({ where: { token, active: true }, select: { id: true, label: true, waiterCalledAt: true } }),
    );
    if (!table) throw new NotFoundException('Mesa não encontrada. Leia de novo o QR da mesa.');
    return table;
  }

  @Get('session')
  async session(@Param('tableToken') token: string, @CurrentTenant() t: TenantContext) {
    const table = await this.table(t.id, token);
    return this.prisma.withTenant(t.id, async (tx) => {
      const tab = await tx.tab.findFirst({
        where: { tableId: table.id, status: 'OPEN' },
        include: { orders: { orderBy: { createdAt: 'asc' }, include: { items: { orderBy: { id: 'asc' } } } } },
      });
      const totals = tab ? await tabTotals(tx, tab.id) : null;
      return {
        table: { label: table.label },
        waiterCalledAt: table.waiterCalledAt?.toISOString() ?? null,
        tab: tab && totals ? { total: totals.total, paid: totals.paid, billRequestedAt: tab.billRequestedAt?.toISOString() ?? null } : null,
        orders: (tab?.orders ?? []).map((o) => ({
          id: o.id,
          number: o.id.slice(0, 4).toUpperCase(),
          status: o.status,
          createdAt: o.createdAt.toISOString(),
          confirmedAt: o.confirmedAt?.toISOString() ?? null,
          readyAt: o.readyAt?.toISOString() ?? null,
          items: o.items.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, options: optionLabels(i.options), notes: i.notes })),
        })),
      };
    });
  }

  @Post('call-waiter')
  async callWaiter(@Param('tableToken') token: string, @CurrentTenant() t: TenantContext) {
    const table = await this.table(t.id, token);
    const now = new Date();
    if (table.waiterCalledAt && now.getTime() - table.waiterCalledAt.getTime() < WAITER_COOLDOWN_MS) {
      return { calledAt: table.waiterCalledAt.toISOString() };
    }
    await this.prisma.withTenant(t.id, (tx) => tx.diningTable.update({ where: { id: table.id }, data: { waiterCalledAt: now } }));
    await this.bus.publish([new WaiterCalledEvent(t.id, table.id)]);
    return { calledAt: now.toISOString() };
  }

  @Post('request-bill')
  async bill(@Param('tableToken') token: string, @CurrentTenant() t: TenantContext) {
    const table = await this.table(t.id, token);
    const tab = await this.prisma.withTenant(t.id, (tx) => tx.tab.findFirst({ where: { tableId: table.id, status: 'OPEN' }, select: { id: true } }));
    if (!tab) throw new BadRequestException('Ainda não há nada na conta desta mesa.');
    try {
      return await this.requestBill.execute({ tenantId: t.id, tabId: tab.id });
    } catch (e) {
      if (e instanceof TabRuleError || e instanceof TabNotFoundError) throw new BadRequestException(e.message);
      throw e;
    }
  }
}
