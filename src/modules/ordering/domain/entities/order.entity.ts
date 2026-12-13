import { Money } from '../value-objects/money.vo';
import { OrderPlacedEvent } from '../events/order-placed.event';
import { OrderStatusChangedEvent } from '../events/order-status-changed.event';
import type { DomainEvent } from '../../../../shared/domain-event';

export type OrderStatus = 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'IN_PREPARATION' | 'READY' | 'SERVED' | 'CANCELLED';

export interface OrderItem {
  dishId: string;
  name: string;
  unitPrice: Money;
  quantity: number;
  notes?: string;
  /** Opções escolhidas; o preço de cada uma já está incluído em unitPrice */
  options?: ChosenOption[];
}
export interface ChosenOption { group: string; label: string; price: number }

/** Transições permitidas: a máquina de estados do pedido vive no domínio. */
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_CONFIRMATION: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['IN_PREPARATION', 'CANCELLED'],
  IN_PREPARATION: ['READY'],
  READY: ['SERVED'],
  SERVED: [],
  CANCELLED: [],
};

export class Order {
  private events: DomainEvent[] = [];

  private constructor(
    readonly id: string,
    readonly tenantId: string,
    readonly tableId: string,
    readonly tabId: string | null,
    private _items: OrderItem[],
    private _status: OrderStatus,
  ) {}

  static place(props: { id: string; tenantId: string; tableId: string; tabId?: string | null; items: OrderItem[]; requiresConfirmation: boolean }): Order {
    if (props.items.length === 0) throw new Error('Um pedido precisa de pelo menos um item.');
    if (props.items.some((i) => i.quantity <= 0)) throw new Error('Quantidade inválida.');

    const status: OrderStatus = props.requiresConfirmation ? 'PENDING_CONFIRMATION' : 'CONFIRMED';
    const order = new Order(props.id, props.tenantId, props.tableId, props.tabId ?? null, props.items, status);
    order.events.push(new OrderPlacedEvent(props.tenantId, props.id, props.tableId));
    return order;
  }

  static restore(props: { id: string; tenantId: string; tableId: string; tabId?: string | null; items: OrderItem[]; status: OrderStatus }): Order {
    return new Order(props.id, props.tenantId, props.tableId, props.tabId ?? null, props.items, props.status);
  }

  get status(): OrderStatus {
    return this._status;
  }

  get items(): readonly OrderItem[] {
    return this._items;
  }

  total(): Money {
    const currency = this._items[0].unitPrice.currency;
    return this._items.reduce((acc, i) => acc.add(i.unitPrice.multiply(i.quantity)), Money.of(0, currency));
  }

  transitionTo(next: OrderStatus): void {
    if (!TRANSITIONS[this._status].includes(next)) {
      throw new Error(`Transição inválida: ${this._status} -> ${next}`);
    }
    this.events.push(new OrderStatusChangedEvent(this.tenantId, this.id, this._status, next));
    this._status = next;
  }

  pullEvents(): DomainEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}
