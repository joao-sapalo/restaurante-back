import { describe, expect, it } from 'vitest';
import { averageCost, consumption, doses, stockState, toBuy, toMilli, valueOf } from './stock-math';

describe('contas do stock', () => {
  it('converte para milésimos sem erros de vírgula', () => {
    expect(toMilli(0.35)).toBe(350);
    expect(toMilli(0.1 + 0.2)).toBe(300);
  });

  it('custo médio ponderado depois de uma compra', () => {
    // 6,4 kg a 2 800 Kz/kg + 10 kg por 28 500 Kz → (17 920 + 28 500) / 16,4 = 2 830,49 Kz/kg
    expect(averageCost(6400, 280000, 10000, 2850000)).toBe(283049);
  });

  it('com o stock a zero ou negativo vale o preço da compra', () => {
    expect(averageCost(0, 280000, 4000, 1520000)).toBe(380000);
    expect(averageCost(-500, 280000, 4000, 1520000)).toBe(380000);
  });

  it('valor e estado', () => {
    expect(valueOf(6400, 280000)).toBe(1792000);
    expect(stockState(0, 4000)).toBe('OUT');
    expect(stockState(6400, 10000)).toBe('LOW');
    expect(stockState(14200, 8000)).toBe('OK');
  });

  it('lista de compras: volta ao dobro do mínimo, à unidade inteira', () => {
    expect(toBuy(6400, 10000)).toBe(14000);
    expect(toBuy(-1000, 4000)).toBe(8000);
    expect(toBuy(20000, 10000)).toBe(0);
  });

  it('consumo de um pedido e doses possíveis', () => {
    const recipes = new Map([
      ['muamba', [{ itemId: 'galinha', qty: 350 }, { itemId: 'oleo', qty: 50 }]],
      ['cuca', [{ itemId: 'cuca', qty: 1000 }]],
    ]);
    const c = consumption([{ dishId: 'muamba', quantity: 2 }, { dishId: 'cuca', quantity: 3 }, { dishId: 'sem-receita', quantity: 1 }], recipes);
    expect(Object.fromEntries(c)).toEqual({ galinha: 700, oleo: 100, cuca: 3000 });
    const stock = new Map([['galinha', 6400], ['oleo', 4500]]);
    expect(doses(recipes.get('muamba')!, stock)).toBe(18);
    expect(doses([], stock)).toBeNull();
    expect(doses([{ itemId: 'corvina', qty: 200 }], stock)).toBe(0);
  });
});
