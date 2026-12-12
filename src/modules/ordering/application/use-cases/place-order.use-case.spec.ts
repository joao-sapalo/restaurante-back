import { describe, it, expect } from 'vitest';
import { PlaceOrderUseCase } from './place-order.use-case';
import { InMemoryOrderRepository } from '../../infrastructure/persistence/in-memory-order.repository';

function setup() {
  const orders = new InMemoryOrderRepository();
  const published: object[] = [];
  const useCase = new PlaceOrderUseCase(
    orders,
    {
      getDishes: async () => [
        { id: 'd1', name: 'Muamba', price: 850000, currency: 'AOA', available: true },
        { id: 'd2', name: 'Múcua', price: 150000, currency: 'AOA', available: false },
      ],
    },
    { findByToken: async (_t, token) => (token === 'mesa-5' ? { id: 'table-5', label: 'Mesa 5' } : null) },
    { next: () => 'order-1' },
    { publish: async (e) => void published.push(...e) },
  );
  return { useCase, orders, published };
}

describe('PlaceOrderUseCase', () => {
  it('usa o preço do servidor, resolve a mesa e publica OrderPlaced', async () => {
    const { useCase, orders, published } = setup();
    const result = await useCase.execute({ tenantId: 't1', tableToken: 'mesa-5', items: [{ dishId: 'd1', quantity: 2 }], requiresConfirmation: false });
    expect(result.total).toBe(1700000);
    const saved = await orders.findById('t1', 'order-1');
    expect(saved?.tableId).toBe('table-5');
    expect(saved?.status).toBe('CONFIRMED');
    expect(published).toHaveLength(1);
  });

  it('recusa mesa desconhecida', async () => {
    const { useCase } = setup();
    await expect(useCase.execute({ tenantId: 't1', tableToken: 'falsa', items: [{ dishId: 'd1', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('Mesa não encontrada');
  });

  it('recusa prato esgotado', async () => {
    const { useCase } = setup();
    await expect(useCase.execute({ tenantId: 't1', tableToken: 'mesa-5', items: [{ dishId: 'd2', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('esgotado');
  });
});
