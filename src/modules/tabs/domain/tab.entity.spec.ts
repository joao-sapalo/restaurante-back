import { describe, expect, it } from 'vitest';
import { Tab } from './tab.entity';

const tab = (total = 31900, paid = 0) => new Tab('tab1', 't1', 'm7', 'OPEN', total, paid, null);

describe('Tab', () => {
  it('fecha quando o total fica pago e calcula o troco em numerário', () => {
    const t = tab();
    const p = t.registerPayment({ method: 'CASH', amount: 31900, received: 40000 });
    expect(p.change).toBe(8100);
    expect(t.status).toBe('CLOSED');
    expect(t.pullEvents().map((e) => e.name)).toEqual(['tabs.payment_registered', 'tabs.closed']);
  });

  it('aceita pagamentos parciais (conta dividida) e só fecha no último', () => {
    const t = tab(30000);
    t.registerPayment({ method: 'MULTICAIXA_EXPRESS', amount: 10000 });
    t.registerPayment({ method: 'CARD_TPA', amount: 10000 });
    expect(t.status).toBe('OPEN');
    expect(t.remaining).toBe(10000);
    t.registerPayment({ method: 'CASH', amount: 10000 });
    expect(t.status).toBe('CLOSED');
  });

  it('recusa pagar mais do que falta', () => {
    expect(() => tab(1000, 500).registerPayment({ method: 'CARD_TPA', amount: 600 })).toThrow('maior do que o valor em falta');
  });

  it('recusa numerário insuficiente', () => {
    expect(() => tab().registerPayment({ method: 'CASH', amount: 31900, received: 30000 })).toThrow('não cobre');
  });

  it('recusa operações numa conta fechada ou vazia', () => {
    const closed = new Tab('x', 't1', 'm1', 'CLOSED', 1000, 1000, null);
    expect(() => closed.registerPayment({ method: 'CASH', amount: 1 })).toThrow('fechada');
    expect(() => tab(0).requestBill()).toThrow('vazia');
  });

  it('fecha uma conta vazia sem pagamento', () => {
    const t = tab(0);
    t.closeEmpty();
    expect(t.status).toBe('CLOSED');
    expect(t.pullEvents().map((e) => e.name)).toEqual(['tabs.closed']);
  });

  it('não fecha sem pagamento uma conta com consumo', () => {
    expect(() => tab(31900).closeEmpty()).toThrow('consumo');
    expect(() => new Tab('x', 't1', 'm1', 'CLOSED', 0, 0, null).closeEmpty()).toThrow('fechada');
  });

  it('guarda a referência do TPA, mas não em numerário', () => {
    expect(tab().registerPayment({ method: 'CARD_TPA', amount: 1000, reference: ' 004521 ' }).reference).toBe('004521');
    expect(tab().registerPayment({ method: 'CASH', amount: 1000, reference: '004521' }).reference).toBeUndefined();
  });
});
