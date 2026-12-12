import { Order } from '../../domain/entities/order.entity';
import { Money } from '../../domain/value-objects/money.vo';
import { OrderRepository } from '../../domain/repositories/order.repository';
import { EventPublisher, IdGenerator, MenuReader, TableReader } from '../../../../shared/ports';

export interface PlaceOrderInput {
  tenantId: string;
  tableToken: string;
  items: Array<{ dishId: string; quantity: number; notes?: string }>;
  requiresConfirmation: boolean;
}

export class PlaceOrderError extends Error {}

/** Caso de uso puro: sem NestJS, sem Prisma. Testável com fakes em memória. */
export class PlaceOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly menu: MenuReader,
    private readonly tables: TableReader,
    private readonly ids: IdGenerator,
    private readonly events: EventPublisher,
  ) {}

  async execute(input: PlaceOrderInput): Promise<{ orderId: string; total: number; currency: string }> {
    const table = await this.tables.findByToken(input.tenantId, input.tableToken);
    if (!table) throw new PlaceOrderError('Mesa não encontrada.');

    const dishes = await this.menu.getDishes(input.tenantId, input.items.map((i) => i.dishId));
    const byId = new Map(dishes.map((d) => [d.id, d]));

    const items = input.items.map((i) => {
      const dish = byId.get(i.dishId);
      if (!dish) throw new PlaceOrderError(`Prato não encontrado: ${i.dishId}`);
      if (!dish.available) throw new PlaceOrderError(`Prato esgotado: ${dish.name}`);
      return { dishId: dish.id, name: dish.name, unitPrice: Money.of(dish.price, dish.currency), quantity: i.quantity, notes: i.notes };
    });

    const order = Order.place({ id: this.ids.next(), tenantId: input.tenantId, tableId: table.id, items, requiresConfirmation: input.requiresConfirmation });

    await this.orders.save(order);
    await this.events.publish(order.pullEvents());

    const total = order.total();
    return { orderId: order.id, total: total.amount, currency: total.currency };
  }
}
