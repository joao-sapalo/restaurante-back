import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import { PlaceOrderError, PlaceOrderUseCase } from '../../application/use-cases/place-order.use-case';
import { ORDER_REPOSITORY, OrderRepository } from '../../domain/repositories/order.repository';
import { CurrentTenant } from '../../../tenancy/current-tenant.decorator';
import type { TenantContext } from '../../../tenancy/tenant.middleware';
import { isOpenAt } from '../../../settings/opening-hours';

/** Validação na fronteira: tudo o que vem do cliente é não-confiável. */
export const PlaceOrderBody = z.object({
  items: z
    .array(
      z.object({
        dishId: z.string().uuid(),
        quantity: z.number().int().min(1).max(50),
        notes: z.string().max(200).optional(),
        options: z.array(z.object({ group: z.string().max(60), label: z.string().max(60) })).max(30).optional(),
      }),
    )
    .min(1)
    .max(100),
});

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.flatten());
  return r.data;
}

@Controller()
export class OrdersController {
  constructor(
    @Inject(PlaceOrderUseCase) private readonly placeOrder: PlaceOrderUseCase,
    @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
  ) {}

  /** Pedido feito pelo cliente no QR: fica à espera que o empregado o confirme antes de ir para a cozinha. */
  @Post('tables/:tableToken/orders')
  async create(@Param('tableToken') tableToken: string, @Body() body: unknown, @CurrentTenant() tenant: TenantContext) {
    const input = parse(PlaceOrderBody, body);
    if (!isOpenAt(tenant.openingHours)) throw new BadRequestException('O restaurante está fechado agora. Pode ver o menu, mas os pedidos só abrem no horário de funcionamento.');
    try {
      return await this.placeOrder.execute({ tenantId: tenant.id, table: { token: tableToken }, items: input.items, requiresConfirmation: true });
    } catch (e) {
      if (e instanceof PlaceOrderError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  @Get('orders/:id')
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentTenant() tenant: TenantContext) {
    const order = await this.orders.findById(tenant.id, id);
    if (!order) throw new NotFoundException();
    const total = order.total();
    return {
      id: order.id, status: order.status, total: total.amount, currency: total.currency,
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity })),
    };
  }

}
