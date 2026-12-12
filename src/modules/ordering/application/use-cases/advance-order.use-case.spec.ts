import { describe, it, expect } from 'vitest';
import { AdvanceOrderUseCase, InvalidTransitionError, OrderNotFoundError } from './advance-order.use-case';
import { InMemoryOrderRepository } from '../../infrastructure/persistence/in-memory-order.repository';
import { Order } from '../../domain/entities/order.entity';
import { Money } from '../../domain/value-objects/money.vo';
import type { DomainEvent } from '../../../../shared/domain-event';

async function setup() {
  const orders = new InMemoryOrderRepository();
  const published: DomainEvent[] = [];
  const order = Order.place({
    id: 'o1', tenantId: 't1', tableId: 'm1', requiresConfirmation: false,
    items: [{ dishId: 'd1', name: 'Muamba', unitPrice: Money.of(100, 'AOA'), quantity: 1 }],
  });
  order.pullEvents();
  await orders.save(order);
  return { useCase: new AdvanceOrderUseCase(orders, { publish: async (e) => void published.push(...e) }), orders, published };
}

describe('AdvanceOrderUseCase', () => {
  it('muda o estado e publica OrderStatusChanged', async () => {
    const { useCase, published } = await setup();
    await expect(useCase.execute({ tenantId: 't1', orderId: 'o1', to: 'IN_PREPARATION' })).resolves.toEqual({ orderId: 'o1', status: 'IN_PREPARATION' });
    expect(published).toMatchObject([{ name: 'ordering.order_status_changed', from: 'CONFIRMED', to: 'IN_PREPARATION' }]);
  });

  it('recusa saltar etapas', async () => {
    const { useCase, published } = await setup();
    await expect(useCase.execute({ tenantId: 't1', orderId: 'o1', to: 'SERVED' })).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(published).toHaveLength(0);
  });

  it('não encontra pedidos de outro tenant', async () => {
    const { useCase } = await setup();
    await expect(useCase.execute({ tenantId: 'outro', orderId: 'o1', to: 'IN_PREPARATION' })).rejects.toBeInstanceOf(OrderNotFoundError);
  });
});
