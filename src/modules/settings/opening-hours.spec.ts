import { describe, expect, it } from 'vitest';
import { isOpenAt } from './opening-hours';

const week = (d: { open: string; close: string } | null) => ({ days: Array.from({ length: 7 }, () => d) });
/** Hora de Luanda (UTC+1) → Date. 2026-12-14 é uma segunda-feira. */
const luanda = (iso: string) => new Date(new Date(`${iso}Z`).getTime() - 60 * 60_000);

describe('isOpenAt (horário em hora de Angola)', () => {
  it('sem horário está sempre aberto', () => {
    expect(isOpenAt(null, luanda('2026-12-14T03:00'))).toBe(true);
  });
  it('dentro e fora de um horário normal', () => {
    const h = week({ open: '11:00', close: '23:00' });
    expect(isOpenAt(h, luanda('2026-12-14T10:59'))).toBe(false);
    expect(isOpenAt(h, luanda('2026-12-14T11:00'))).toBe(true);
    expect(isOpenAt(h, luanda('2026-12-14T22:59'))).toBe(true);
    expect(isOpenAt(h, luanda('2026-12-14T23:00'))).toBe(false);
  });
  it('horário que passa da meia-noite conta no dia em que abriu', () => {
    const days = Array.from({ length: 7 }, () => null as null | { open: string; close: string });
    days[4] = { open: '18:00', close: '02:00' }; // sexta
    expect(isOpenAt({ days }, luanda('2026-12-18T23:30'))).toBe(true); // sexta
    expect(isOpenAt({ days }, luanda('2026-12-19T01:30'))).toBe(true); // madrugada de sábado
    expect(isOpenAt({ days }, luanda('2026-12-19T02:00'))).toBe(false);
    expect(isOpenAt({ days }, luanda('2026-12-19T19:00'))).toBe(false); // sábado fechado
  });
  it('dia fechado e horário inválido', () => {
    const days = Array.from({ length: 7 }, () => ({ open: '11:00', close: '23:00' }) as { open: string; close: string } | null);
    days[0] = null; // segunda
    expect(isOpenAt({ days }, luanda('2026-12-14T12:00'))).toBe(false);
    expect(isOpenAt({ days: [] }, luanda('2026-12-14T12:00'))).toBe(true);
  });
});
