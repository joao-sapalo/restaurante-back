import { BadRequestException, Body, Controller, Get, Inject, MessageEvent, NotFoundException, Param, ParseUUIDPipe, Patch, Sse, UseGuards } from '@nestjs/common';
import { filter, interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { KitchenDeviceGuard } from './kitchen-device.guard';
import { KitchenQueries } from './kitchen.queries';
import { InProcessEventBus } from '../../infrastructure/events/in-process-event-bus';
import { AdvanceOrderUseCase, InvalidTransitionError, OrderNotFoundError } from '../ordering/application/use-cases/advance-order.use-case';
import { CurrentTenant } from '../tenancy/current-tenant.decorator';
import type { TenantContext } from '../tenancy/tenant.middleware';

const AdvanceBody = z.object({ status: z.enum(['IN_PREPARATION', 'READY', 'SERVED', 'CANCELLED']) });

@Controller('kitchen')
@UseGuards(KitchenDeviceGuard)
export class KitchenController {
  constructor(
    @Inject(KitchenQueries) private readonly queries: KitchenQueries,
    @Inject(InProcessEventBus) private readonly bus: InProcessEventBus,
    @Inject(AdvanceOrderUseCase) private readonly advanceOrder: AdvanceOrderUseCase,
  ) {}

  /** Usado no emparelhamento: confirma o código e devolve o nome do restaurante. */
  @Get('session')
  session(@CurrentTenant() t: TenantContext) {
    return { restaurant: t.name, slug: t.slug };
  }

  @Get('orders')
  orders(@CurrentTenant() t: TenantContext) {
    return this.queries.activeOrders(t.id);
  }

  /**
   * Server-Sent Events: avisa o ecrã quando há pedidos novos ou mudanças de estado deste restaurante.
   * O ecrã recarrega a lista ao receber um aviso (simples e auto-corrigível se perder mensagens).
   */
  @Sse('stream')
  stream(@CurrentTenant() t: TenantContext): Observable<MessageEvent> {
    const events = this.bus.stream().pipe(
      filter((e) => e.tenantId === t.id),
      map((e): MessageEvent => ({ type: e.name, data: { ...e, tenantId: undefined } })),
    );
    const heartbeat = interval(15_000).pipe(map((): MessageEvent => ({ type: 'heartbeat', data: { at: Date.now() } })));
    return merge(events, heartbeat);
  }

  @Patch('orders/:id/status')
  async advance(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentTenant() t: TenantContext) {
    const parsed = AdvanceBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    try {
      return await this.advanceOrder.execute({ tenantId: t.id, orderId: id, to: parsed.data.status });
    } catch (e) {
      if (e instanceof OrderNotFoundError) throw new NotFoundException(e.message);
      if (e instanceof InvalidTransitionError) throw new BadRequestException(e.message);
      throw e;
    }
  }
}
