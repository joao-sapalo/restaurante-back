import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, MessageEvent, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Sse, UseGuards } from '@nestjs/common';
import { filter, interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { StaffGuard, CurrentStaff } from '../identity/staff-auth';
import type { StaffClaims } from '../identity/token.service';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';
import { PosQueries } from './pos.queries';
import { InProcessEventBus } from '../../infrastructure/events/in-process-event-bus';
import type { DomainEvent } from '../../shared/domain-event';
import { PlaceOrderError, PlaceOrderUseCase } from '../ordering/application/use-cases/place-order.use-case';
import { AdvanceOrderUseCase, InvalidTransitionError, OrderNotFoundError } from '../ordering/application/use-cases/advance-order.use-case';
import { PrismaTabRepository } from '../tabs/infrastructure/prisma-tab.repository';
import { CloseEmptyTabUseCase, OpenTabUseCase, RegisterPaymentUseCase, RequestBillUseCase, TabNotFoundError, TabRuleError } from '../tabs/application/tab-use-cases';

const OpenBody = z.object({ people: z.number().int().min(1).max(50) });
const OrderBody = z.object({
  items: z.array(z.object({ dishId: z.string().uuid(), quantity: z.number().int().min(1).max(50), notes: z.string().max(200).optional() })).min(1).max(100),
});
const PaymentBody = z.object({
  method: z.enum(['CASH', 'MULTICAIXA_EXPRESS', 'CARD_TPA', 'TRANSFER']),
  amount: z.number().int().positive(),
  received: z.number().int().positive().optional(),
  customerNif: z.string().regex(/^[0-9A-Z]{9,14}$/).optional(),
  /** Nº do talão do TPA ou da operação (opcional) */
  reference: z.string().trim().max(40).regex(/^[0-9A-Za-z \-\/]*$/).optional(),
});
/** A sala confirma ou recusa os pedidos do QR e marca como servidos os que estão prontos. */
const ServiceBody = z.object({ apply: z.boolean() });
const StatusBody = z.object({ status: z.enum(['CONFIRMED', 'CANCELLED', 'SERVED']) });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.flatten());
  return r.data;
}

/** Converte erros de domínio em respostas HTTP. */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TabNotFoundError || e instanceof OrderNotFoundError) throw new NotFoundException(e.message);
    if (e instanceof TabRuleError || e instanceof PlaceOrderError || e instanceof InvalidTransitionError) throw new BadRequestException(e.message);
    throw e;
  }
}

@Controller('pos')
@UseGuards(StaffGuard)
export class PosController {
  constructor(
    @Inject(PosQueries) private readonly queries: PosQueries,
    @Inject(InProcessEventBus) private readonly bus: InProcessEventBus,
    @Inject(PlaceOrderUseCase) private readonly placeOrder: PlaceOrderUseCase,
    @Inject(AdvanceOrderUseCase) private readonly advanceOrder: AdvanceOrderUseCase,
    @Inject(OpenTabUseCase) private readonly openTab: OpenTabUseCase,
    @Inject(RequestBillUseCase) private readonly requestBill: RequestBillUseCase,
    @Inject(RegisterPaymentUseCase) private readonly registerPayment: RegisterPaymentUseCase,
    @Inject(CloseEmptyTabUseCase) private readonly closeEmptyTab: CloseEmptyTabUseCase,
    @Inject(PrismaTabRepository) private readonly tabs: PrismaTabRepository,
  ) {}

  private assertPosRole(staff: StaffClaims) {
    if (staff.role === 'KITCHEN') throw new ForbiddenException('Sem acesso ao POS.');
  }

  @Get('floor')
  floor(@CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    return this.queries.floor(t.id);
  }

  @Get('catalog')
  catalog(@CurrentTenant() t: TenantContext) {
    return this.queries.catalog(t.id);
  }

  @Get('tables/:tableId')
  async table(@Param('tableId', ParseUUIDPipe) tableId: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const r = await this.queries.table(t.id, tableId, t.serviceRate);
    if (!r) throw new NotFoundException('Mesa não encontrada.');
    return r;
  }

  @Post('tables/:tableId/open')
  open(@Param('tableId', ParseUUIDPipe) tableId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const { people } = parse(OpenBody, body);
    return run(() => this.openTab.execute({ tenantId: t.id, tableId, people, staffId: s.sub }));
  }

  @Post('tables/:tableId/orders')
  order(@Param('tableId', ParseUUIDPipe) tableId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const { items } = parse(OrderBody, body);
    return run(() => this.placeOrder.execute({ tenantId: t.id, table: { id: tableId }, items, requiresConfirmation: false, staffId: s.sub }));
  }

  @Patch('orders/:orderId/status')
  serve(@Param('orderId', ParseUUIDPipe) orderId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const { status } = parse(StatusBody, body);
    return run(() => this.advanceOrder.execute({ tenantId: t.id, orderId, to: status }));
  }

  /** Alguém da sala foi à mesa que chamou pelo QR. */
  @Post('tables/:tableId/waiter-answered')
  async waiterAnswered(@Param('tableId', ParseUUIDPipe) tableId: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const ok = await this.queries.answerWaiterCall(t.id, tableId);
    if (!ok) throw new NotFoundException('Mesa não encontrada.');
    await this.bus.publish([{ name: 'tables.waiter_answered', tenantId: t.id, tableId, occurredAt: new Date() } as DomainEvent]);
    return { ok: true };
  }

  @Post('tabs/:tabId/request-bill')
  bill(@Param('tabId', ParseUUIDPipe) tabId: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    return run(() => this.requestBill.execute({ tenantId: t.id, tabId }));
  }

  @Post('tabs/:tabId/payments')
  pay(@Param('tabId', ParseUUIDPipe) tabId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const input = parse(PaymentBody, body);
    return run(() => this.registerPayment.execute({ tenantId: t.id, tabId, staffId: s.sub, ...input }));
  }

  /** O cliente aceitou (ou recusou) a taxa de serviço que o restaurante propõe nas Definições. */
  @Post('tabs/:tabId/service')
  async service(@Param('tabId', ParseUUIDPipe) tabId: string, @Body() body: unknown, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const { apply } = parse(ServiceBody, body);
    if (apply && t.serviceRate <= 0) throw new BadRequestException('O restaurante não usa taxa de serviço. Pode ligá-la em Definições → Restaurante.');
    const r = await run(() => this.tabs.setServiceRate(t.id, tabId, apply ? t.serviceRate : 0));
    if (!r) throw new NotFoundException('Conta não encontrada.');
    await this.bus.publish([{ name: 'tabs.service_changed', tenantId: t.id, tableId: r.tableId, occurredAt: new Date() } as DomainEvent]);
    return { serviceRate: r.serviceRate, service: r.service, total: r.total, remaining: r.total - r.paid };
  }

  /** Talão da conta: com a conta aberta serve para o cliente conferir; fechada, é o talão do pagamento. */
  @Get('tabs/:tabId/receipt')
  async receipt(@Param('tabId', ParseUUIDPipe) tabId: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    const r = await this.queries.receipt(t.id, tabId);
    if (!r) throw new NotFoundException('Conta não encontrada.');
    return r;
  }

  /** Fecha uma conta sem consumo (mesa aberta por engano). Com consumo, a conta fecha-se pelo pagamento. */
  @Post('tabs/:tabId/close')
  close(@Param('tabId', ParseUUIDPipe) tabId: string, @CurrentTenant() t: TenantContext, @CurrentStaff() s: StaffClaims) {
    this.assertPosRole(s);
    return run(() => this.closeEmptyTab.execute({ tenantId: t.id, tabId }));
  }

  /** Avisos em tempo real para o POS: pedidos, cozinha, contas. O ecrã recarrega o que precisa. */
  @Sse('stream')
  stream(@CurrentTenant() t: TenantContext): Observable<MessageEvent> {
    const events = this.bus.stream().pipe(
      filter((e) => e.tenantId === t.id),
      map((e): MessageEvent => ({ type: e.name, data: { ...e, tenantId: undefined } })),
    );
    const heartbeat = interval(15_000).pipe(map((): MessageEvent => ({ type: 'heartbeat', data: { at: Date.now() } })));
    return merge(events, heartbeat);
  }
}
