import { describe, expect, it } from 'vitest';
import { dayStartOf, isoDay } from './operations.queries';

describe('dia de Angola (UTC+1)', () => {
  it('o dia começa às 23h UTC da véspera', () => {
    expect(new Date(dayStartOf('2026-12-14')).toISOString()).toBe('2026-12-13T23:00:00.000Z');
    expect(isoDay(dayStartOf('2026-12-14'))).toBe('2026-12-14');
  });

  it('sem data é hoje, mesmo depois das 23h UTC', () => {
    const late = Date.parse('2026-12-14T23:30:00Z'); // 00h30 de dia 15 em Luanda
    expect(isoDay(dayStartOf(undefined, late))).toBe('2026-12-15');
  });

  it('recusa datas mal escritas', () => {
    expect(() => dayStartOf('14/12/2026')).toThrow(RangeError);
    expect(() => dayStartOf('2026-1-4')).toThrow(RangeError);
  });
});
