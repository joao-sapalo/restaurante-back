import { z } from 'zod';

/** Alergénios reconhecidos (chaves em minúsculas, como ficam guardadas e chegam ao menu). */
export const ALLERGENS = ['glúten', 'leite', 'ovo', 'amendoim', 'frutos de casca rija', 'peixe', 'marisco', 'soja', 'sésamo', 'mostarda', 'aipo', 'sulfitos'] as const;


const OptionSchema = z.object({
  label: z.string().trim().min(1).max(60),
  /** Acréscimo ao preço, em unidades mínimas (0 = incluído) */
  price: z.number().int().min(0).max(100_000_000),
});

export const OptionGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    required: z.boolean(),
    /** Máximo de opções que o cliente pode escolher */
    max: z.number().int().min(1).max(20),
    options: z.array(OptionSchema).min(1).max(30),
  })
  .refine((g) => g.max <= g.options.length, { message: 'O máximo de escolhas não pode passar o número de opções.', path: ['max'] });
export type OptionGroup = z.infer<typeof OptionGroupSchema>;

export const ProductInputSchema = z.object({
  name: z.string().trim().min(2, 'O nome é obrigatório.').max(80),
  description: z.string().trim().max(160).default(''),
  categoryId: z.string().uuid(),
  code: z.string().trim().max(20).regex(/^[A-Za-z0-9._-]*$/, 'O código só pode ter letras, números, ponto, hífen e sublinhado.').optional().transform((v) => v || null),
  prepMinutes: z.number().int().min(0).max(240).nullable().optional(),
  /** Preço de venda com IVA incluído, em unidades mínimas (cêntimos) */
  price: z.number().int().min(0).max(1_000_000_000),
  /** Taxa de IVA em percentagem: 14 = taxa geral; 0 = isento; outras taxas ficam a cargo do contabilista. */
  vatRate: z.number().int().min(0).max(30),
  allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length).default([]),
  optionGroups: z.array(OptionGroupSchema).max(10).default([]),
  available: z.boolean(),
  showInMenu: z.boolean(),
  showInPos: z.boolean(),
});
export type ProductInput = z.infer<typeof ProductInputSchema>;

export const CategoryInputSchema = z.object({ name: z.string().trim().min(2).max(40) });

/** Separa o IVA de um preço que já o inclui (arredonda ao cêntimo). */
export function splitVat(priceWithVat: number, ratePct: number): { net: number; vat: number } {
  const net = Math.round((priceWithVat * 100) / (100 + ratePct));
  return { net, vat: priceWithVat - net };
}
