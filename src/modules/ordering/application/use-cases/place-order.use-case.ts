import { Order } from '../../domain/entities/order.entity';
import { Money } from '../../domain/value-objects/money.vo';
import { OrderRepository } from '../../domain/repositories/order.repository';
import { EventPublisher, IdGenerator, MenuReader, TableReader } from '../../../../shared/ports';
import type { TabOpener } from '../../../tabs/domain/tab.repository';
import { TabOpenedEvent } from '../../../tabs/domain/tab.events';

export interface PlaceOrderInput {
  tenantId: string;
  /** Pelo QR do cliente (token) ou pelo POS (id da mesa) */
  table: { token: string } | { id: string };
  items: Array<{ dishId: string; quantity: number; notes?: string }>;
  requiresConfirmation: boolean;
  staffId?: string;
}

export class PlaceOrderError extends Error {}

/** Caso de uso puro: sem NestJS, sem Prisma. Testável com fakes em memória. */
export class PlaceOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly menu: MenuReader,
    private readonly tables: TableReader,
    private readonly tabs: TabOpener,
    private readonly ids: IdGenerator,
    private readonly events: EventPublisher,
  ) {}

  async execute(input: PlaceOrderInput): Promise<{ orderId: string; tabId: string; total: number; currency: string }> {
    const table = 'token' in input.table
      ? await this.tables.findByToken(input.tenantId, input.table.token)
      : await this.tables.findById(input.tenantId, input.table.id);
    if (!table) throw new PlaceOrderError('Mesa não encontrada.');

    const dishes = await this.menu.getDishes(input.tenantId, input.items.map((i) => i.dishId));
    const byId = new Map(dishes.map((d) => [d.id, d]));

    // O cliente (QR) só pode pedir o que está no menu; a caixa só o que está no POS.
    const fromMenu = 'token' in input.table;

    const items = input.items.map((i) => {
      const dish = byId.get(i.dishId);
      if (!dish) throw new PlaceOrderError(`Prato não encontrado: ${i.dishId}`);
      if (fromMenu ? !dish.showInMenu : !dish.showInPos) throw new PlaceOrderError(`Prato indisponível: ${dish.name}`);
      if (!dish.available) throw new PlaceOrderError(`Prato esgotado: ${dish.name}`);
      return { dishId: dish.id, name: dish.name, unitPrice: Money.of(dish.price, dish.currency), quantity: i.quantity, notes: i.notes };
    });

    // Cada pedido pertence à conta aberta da mesa (abre-se uma se a mesa estava livre).
    const { tabId, created } = await this.tabs.ensureOpenTab(input.tenantId, table.id, { openedById: input.staffId });

    const order = Order.place({ id: this.ids.next(), tenantId: input.tenantId, tableId: table.id, tabId, items, requiresConfirmation: input.requiresConfirmation });

    await this.orders.save(order);
    const events = order.pullEvents();
    if (created) events.unshift(new TabOpenedEvent(input.tenantId, tabId, table.id));
    await this.events.publish(events);

    const total = order.total();
    return { orderId: order.id, tabId, total: total.amount, currency: total.currency };
  }
}
