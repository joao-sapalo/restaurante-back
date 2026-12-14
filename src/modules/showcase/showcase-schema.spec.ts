import { describe, expect, it } from 'vitest';
import { readShowcase, ShowcaseSchema } from './showcase-schema';

const scene = (n: number) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, imageUrl: `http://localhost:3011/media/t/${n}.jpg`, label: `Cena ${n}`, title: 'Um título' });
const base = { scenes: [scene(1), scene(2)], whatsapp: '244923000000' };

describe('montra', () => {
  it('um rascunho desligado grava-se sem cenas nem WhatsApp', () => {
    expect(ShowcaseSchema.safeParse({ scenes: [] }).success).toBe(true);
  });

  it('para publicar são precisas 2 cenas e o WhatsApp', () => {
    expect(ShowcaseSchema.safeParse({ ...base, enabled: true }).success).toBe(true);
    expect(ShowcaseSchema.safeParse({ ...base, enabled: true, scenes: [scene(1)] }).success).toBe(false);
    expect(ShowcaseSchema.safeParse({ ...base, enabled: true, whatsapp: '' }).success).toBe(false);
  });

  it('valores por omissão e limites', () => {
    const r = ShowcaseSchema.parse(base);
    expect(r.scenes[0]).toMatchObject({ move: 'in', side: 'l', kicker: null, body: null, cta: null, lines: [] });
    expect(ShowcaseSchema.safeParse({ ...base, scenes: [{ ...scene(1), lines: [1, 2, 3, 4].map(() => ({ label: 'a', value: 'b' })) }] }).success).toBe(false);
    expect(r.theme).toBe('NONE');
    expect(ShowcaseSchema.safeParse({ ...base, whatsapp: '+244 923' }).success).toBe(false);
    expect(ShowcaseSchema.safeParse({ ...base, scenes: [scene(1), scene(1)] }).success).toBe(false);
    expect(ShowcaseSchema.safeParse({ ...base, scenes: [{ ...scene(1), move: 'spin' }] }).success).toBe(false);
  });

  it('um JSON estragado na base não rebenta a página', () => {
    expect(readShowcase(null)).toBeNull();
    expect(readShowcase({ enabled: true, scenes: 'x' })).toBeNull();
    expect(readShowcase(base)?.enabled).toBe(false);
  });
});
