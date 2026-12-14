import { z } from 'zod';

/**
 * Montra imersiva: a página pública do restaurante, com a viagem de câmara entre fotos.
 * Guarda-se em tenants.showcase (JSON) e valida-se sempre por este esquema, à entrada e à saída.
 */
const text = (max: number) => z.string().trim().max(max);
const optional = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().default(null);

export const MOVES = ['in', 'left', 'right', 'up'] as const;
export const THEMES = ['NONE', 'NATAL', 'REVEILLON', 'FESTAS'] as const;

export const SceneSchema = z.object({
  id: z.string().uuid(),
  imageUrl: z.string().url().max(500),
  /** Nome curto no trilho de capítulos */
  label: text(24).min(1, 'Dê um nome curto à cena.'),
  /** Linha pequena por cima do título (ex.: "24 de Dezembro") */
  kicker: optional(40),
  title: text(80).min(2, 'Cada cena precisa de um título.'),
  body: optional(280),
  /** Como a câmara entra na cena */
  move: z.enum(MOVES).default('in'),
  /** Lado do cartão de texto */
  side: z.enum(['l', 'r']).default('l'),
  /** Linhas de preço no cartão (ex.: "Menu de Natal" · "45 000 Kz") */
  lines: z.array(z.object({ label: text(40).min(1), value: text(20).min(1) })).max(3).default([]),
  /** Botão de reserva com esta escolha já preenchida (opcional) */
  cta: optional(40),
});

export const EventSchema = z.object({
  date: text(30).min(1),
  name: text(40).min(2),
  price: optional(30),
  body: optional(160),
});

export const ShowcaseSchema = z.object({
  enabled: z.boolean().default(false),
  theme: z.enum(THEMES).default('NONE'),
  /** WhatsApp para as reservas: indicativo + número, só algarismos */
  whatsapp: z.string().trim().regex(/^\d{9,15}$/, 'WhatsApp com indicativo, só algarismos (ex.: 244923000000).').or(z.literal('')).transform((v) => v || null).nullable().default(null),
  /** A primeira cena é a abertura: o título dela aparece em grande, com o nome do restaurante. */
  scenes: z.array(SceneSchema).max(10, 'No máximo 10 cenas.'),
  events: z.array(EventSchema).max(6).default([]),
  hours: optional(80),
}).superRefine((s, ctx) => {
  if (s.enabled && s.scenes.length < 2) ctx.addIssue({ code: 'custom', path: ['scenes'], message: 'Para publicar a montra são precisas pelo menos 2 cenas com foto.' });
  if (s.enabled && !s.whatsapp) ctx.addIssue({ code: 'custom', path: ['whatsapp'], message: 'Indique o WhatsApp das reservas para publicar a montra.' });
  if (new Set(s.scenes.map((x) => x.id)).size !== s.scenes.length) ctx.addIssue({ code: 'custom', path: ['scenes'], message: 'Cenas repetidas.' });
});
export type Showcase = z.output<typeof ShowcaseSchema>;

/** O que está guardado, ou um rascunho vazio. Um JSON antigo ou estragado nunca rebenta a página. */
export function readShowcase(raw: unknown): Showcase | null {
  if (!raw) return null;
  const r = ShowcaseSchema.safeParse(raw);
  return r.success ? r.data : null;
}

export const EMPTY_SHOWCASE: Showcase = {
  enabled: false, theme: 'NONE', whatsapp: null, scenes: [], events: [], hours: null,
};
