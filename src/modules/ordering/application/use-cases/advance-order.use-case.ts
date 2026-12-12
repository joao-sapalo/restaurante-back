import { OrderStatus } from '../../domain/entities/order.entity';
import { OrderRepository } from '../../domain/repositories/order.repository';
import { EventPublisher } from '../../../../shared/ports';

export class OrderNotFoundError extends Error {}
export class InvalidTransitionError extends Error {}

/** Usado pelo KDS e pelo empregado para mudar o estado do pedido. */
export class AdvanceOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
  ) {}

  async execute(input: { tenantId: string; orderId: string; to: OrderStatus }) {
    const order = await this.orders.findById(input.tenantId, input.orderId);
    if (!order) throw new OrderNotFoundError('Pedido não encontrado.');
    try {
      order.transitionTo(input.to);
    } catch (e) {
      throw new InvalidTransitionError((e as Error).message);
    }
    await this.orders.save(order);
    await this.events.publish(order.pullEvents());
    return { orderId: order.id, status: order.status };
  }
}
