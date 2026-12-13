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
        { id: 'd1', name: 'Muamba', price: 850000, currency: 'AOA', available: true, showInMenu: true, showInPos: true, optionGroups: [] },
        { id: 'd2', name: 'Múcua', price: 150000, currency: 'AOA', available: false, showInMenu: true, showInPos: true, optionGroups: [] },
        { id: 'd3', name: 'Prato do staff', price: 300000, currency: 'AOA', available: true, showInMenu: false, showInPos: true, optionGroups: [] },
        {
          id: 'd5', name: 'Muamba com escolha', price: 850000, currency: 'AOA', available: true, showInMenu: true, showInPos: true,
          optionGroups: [
            { name: 'Acompanhamento', required: true, max: 1, options: [{ label: 'Funge de bombó', price: 0 }, { label: 'Arroz branco', price: 0 }] },
            { name: 'Extras', required: false, max: 2, options: [{ label: 'Ovo cozido', price: 50000 }, { label: 'Quiabos', price: 80000 }, { label: 'Picante', price: 0 }] },
          ],
        },
        { id: 'd4', name: 'Só no menu', price: 200000, currency: 'AOA', available: true, showInMenu: true, showInPos: false, optionGroups: [] },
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

  it('pelo QR recusa prato escondido do menu, mas a caixa pode lançá-lo', async () => {
    const { useCase, orders } = setup();
    await expect(useCase.execute({ tenantId: 't1', table: { token: 'mesa-5' }, items: [{ dishId: 'd3', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('indisponível');
    expect(await orders.findById('t1', 'order-1')).toBeNull();
    await expect(useCase.execute({ tenantId: 't1', table: { id: 'table-5' }, items: [{ dishId: 'd3', quantity: 1 }], requiresConfirmation: false })).resolves.toMatchObject({ total: 300000 });
  });

  it('pela caixa recusa prato escondido do POS', async () => {
    const { useCase } = setup();
    await expect(useCase.execute({ tenantId: 't1', table: { id: 'table-5' }, items: [{ dishId: 'd4', quantity: 1 }], requiresConfirmation: false })).rejects.toThrow('indisponível');
  });

  it('soma o preço das opções escolhidas e guarda-as no item', async () => {
    const { useCase, orders } = setup();
    const r = await useCase.execute({ tenantId: 't1', table: { token: 'mesa-5' }, requiresConfirmation: true, items: [{ dishId: 'd5', quantity: 2, options: [{ group: 'Acompanhamento', label: 'Arroz branco' }, { group: 'Extras', label: 'Ovo cozido' }] }] });
    expect(r.total).toBe(2 * (850000 + 50000));
    const saved = await orders.findById('t1', 'order-1');
    expect(saved?.status).toBe('PENDING_CONFIRMATION');
    expect(saved?.items[0].options?.map((o) => o.label)).toEqual(['Arroz branco', 'Ovo cozido']);
  });

  it('recusa opções em falta, a mais ou inventadas', async () => {
    const { useCase } = setup();
    const run = (options: Array<{ group: string; label: string }>) => useCase.execute({ tenantId: 't1', table: { token: 'mesa-5' }, requiresConfirmation: true, items: [{ dishId: 'd5', quantity: 1, options }] });
    await expect(run([])).rejects.toThrow('Falta escolher');
    await expect(run([{ group: 'Acompanhamento', label: 'Funge de bombó' }, { group: 'Acompanhamento', label: 'Arroz branco' }])).rejects.toThrow('no máximo 1');
    await expect(run([{ group: 'Acompanhamento', label: 'Lagosta' }])).rejects.toThrow('Opção inválida');
  });
});
