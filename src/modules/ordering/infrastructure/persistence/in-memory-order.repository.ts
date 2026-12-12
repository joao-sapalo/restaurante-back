import { Order } from '../../domain/entities/order.entity';
import { OrderRepository } from '../../domain/repositories/order.repository';

export class InMemoryOrderRepository implements OrderRepository {
  private readonly store = new Map<string, Order>();

  async save(order: Order): Promise<void> {
    this.store.set(`${order.tenantId}:${order.id}`, order);
  }

  async findById(tenantId: string, id: string): Promise<Order | null> {
    return this.store.get(`${tenantId}:${id}`) ?? null;
  }
}
