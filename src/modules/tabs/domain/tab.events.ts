import type { DomainEvent } from '../../../shared/domain-event';

abstract class TabEvent implements DomainEvent {
  abstract readonly name: string;
  constructor(
    readonly tenantId: string,
    readonly tabId: string,
    readonly tableId: string,
    readonly occurredAt: Date = new Date(),
  ) {}
}
export class TabOpenedEvent extends TabEvent { readonly name = 'tabs.opened'; }
export class BillRequestedEvent extends TabEvent { readonly name = 'tabs.bill_requested'; }
export class TabPaymentRegisteredEvent extends TabEvent { readonly name = 'tabs.payment_registered'; }
export class TabClosedEvent extends TabEvent { readonly name = 'tabs.closed'; }
