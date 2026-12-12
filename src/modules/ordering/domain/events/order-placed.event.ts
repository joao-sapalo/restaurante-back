import type { DomainEvent } from '../../../../shared/domain-event';

export class OrderPlacedEvent implements DomainEvent {
  readonly name = 'ordering.order_placed';
  constructor(
    readonly tenantId: string,
    readonly orderId: string,
    readonly tableId: string,
    readonly occurredAt: Date = new Date(),
  ) {}
}
