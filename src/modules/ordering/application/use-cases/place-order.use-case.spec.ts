import { describe, it, expect } from 'vitest';
import { PlaceOrderUseCase } from './place-order.use-case';
import { InMemoryOrderRepository } from '../../infrastructure/persistence/in-memory-order.repository';
import type { DomainEvent } from '../../../../shared/domain-event';

function setup(openTab: string | null = null) {
  const orders = new InMemoryOrderRepository();
  const published: DomainEvent[] = [];
  const useCase = new PlaceOrderUseCase(
    orders,
    {
      getDishes: async () => [
        { id: 'd1', name: 'Muamba', price: 850000, currency: 'AOA', available: true },
        { id: 'd2', name: 'Múcua', price: 150000, currency: 'AOA', available: false },
      ],
    },
    {
      findByToken: async (_t, token) => (token === 'mesa-5' ? { id: 'table-5', label: 'Mesa 5' } : null),
      findById: async (_t, id) => (id === 'table-5' ? { id: 'table-5', label: 'Mesa 5' } : null),
    },
    { ensureOpenTab: async () => (openTab ? { tabId: openTab, created: false } : { tabId: 'tab-new', created: true }) },
    { next: () => 'order-1' },
    { publish: async (e) => void published.push(...e) },
  );
  return { useCase, orders, published };
}

describe('PlaceOrderUseCase', () => {
  it('usa o preço do servidor, abre a conta da mesa e publica os eventos', async () => {
    const { useCase, orders, published } = setup();
    const result = await useCase.execute({ tenantId: 't1', table: { token: 'mesa-5' }, items: [{ dishId: 'd1', quantity: 2 }], requiresConfirmation: false });
    expect(result).toMatchObject({ total: 1700000, tabId: 'tab-new' });
    const saved = await orders.findById('t1', 'order-1');
    expect(saved?.tableId).toBe('table-5');
    expect(saved?.tabId).toBe('tab-new');
    expect(published.map((e) => e.name)).toEqual(['tabs.opened', 'ordering.order_placed']);
  });

  it('pelo POS (id da mesa) junta-se à conta já aberta', async () => {
    const { useCase, published } = setup('tab-7');
    const result = await useCase.execute({ tenantId: 't1', table: { id: 'table-5' }, items: [{ dishId: 'd1', quantity: 1 }], requiresConfirmation: false });
    expect(result.tabId).toBe('tab-7');
    expect(published.map((e) => e.name)).toEqual(['ordering.order_placed']);
  });

  it('recusa mesa desconhecida', async () => {
    const { useCase } = setup();
    await expect(useCase.execute({ tenantId: 't1', table: { token: 'falsa' }, items: [{ dishId: 'd1', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('Mesa não encontrada');
  });

  it('recusa prato esgotado', async () => {
    const { useCase } = setup();
    await expect(useCase.execute({ tenantId: 't1', table: { token: 'mesa-5' }, items: [{ dishId: 'd2', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('esgotado');
  });
});
