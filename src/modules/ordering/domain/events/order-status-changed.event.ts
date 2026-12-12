import type { DomainEvent } from '../../../../shared/domain-event';
import type { OrderStatus } from '../entities/order.entity';

export class OrderStatusChangedEvent implements DomainEvent {
  readonly name = 'ordering.order_status_changed';
  constructor(
    readonly tenantId: string,
    readonly orderId: string,
    readonly from: OrderStatus,
    readonly to: OrderStatus,
    readonly occurredAt: Date = new Date(),
  ) {}
}
