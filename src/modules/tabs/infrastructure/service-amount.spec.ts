import { describe, expect, it } from 'vitest';
import { serviceAmount } from './prisma-tab.repository';

describe('serviceAmount (taxa de serviço, valores em cêntimos)', () => {
  it('sem taxa não soma nada', () => {
    expect(serviceAmount(3_090_000, 0)).toBe(0);
  });
  it('10% de 30 900 Kz são 3 090 Kz', () => {
    expect(serviceAmount(3_090_000, 10)).toBe(309_000);
  });
  it('arredonda ao kwanza inteiro', () => {
    expect(serviceAmount(85_050, 5)).toBe(4_300); // 42,53 Kz → 43 Kz
    expect(serviceAmount(85_000, 5)).toBe(4_300); // 42,50 Kz → 43 Kz
  });
});
