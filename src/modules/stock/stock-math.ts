/**
 * Contas do stock, sem base de dados (para testar à parte).
 * Quantidades em milésimos da unidade (g, mL, milésimo de unidade); dinheiro em cêntimos de Kz.
 */

/** 0,35 kg → 350. Arredonda ao milésimo. */
export const toMilli = (n: number) => Math.round(n * 1000);
/** 350 → 0,35 */
export const fromMilli = (m: number) => m / 1000;

/**
 * Custo médio ponderado depois de uma compra (cêntimos por unidade inteira).
 * Se o stock estava a zero ou negativo, vale o preço desta compra.
 */
export function averageCost(qty: number, avgCost: number, inQty: number, paid: number): number {
  if (inQty <= 0) return avgCost;
  if (qty <= 0) return Math.round((paid * 1000) / inQty);
  return Math.round((qty * avgCost + paid * 1000) / (qty + inQty));
}

/** Valor de uma quantidade ao custo dado (cêntimos). */
export const valueOf = (qty: number, unitCost: number) => Math.round((qty * unitCost) / 1000);

export type StockState = 'OK' | 'LOW' | 'OUT';
export function stockState(qty: number, minQty: number): StockState {
  if (qty <= 0) return 'OUT';
  return qty < minQty ? 'LOW' : 'OK';
}

/** Quantidade a comprar para voltar ao dobro do mínimo (milésimos, arredondada à unidade inteira para cima). */
export function toBuy(qty: number, minQty: number): number {
  const need = minQty * 2 - Math.max(qty, 0);
  return need > 0 ? Math.ceil(need / 1000) * 1000 : 0;
}

export interface RecipeUse { itemId: string; qty: number }

/**
 * Quanto sai de cada artigo para um pedido: soma das receitas × quantidades.
 * Pratos sem receita não descontam nada.
 */
export function consumption(lines: Array<{ dishId: string; quantity: number }>, recipes: Map<string, RecipeUse[]>): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    for (const r of recipes.get(l.dishId) ?? []) out.set(r.itemId, (out.get(r.itemId) ?? 0) + r.qty * l.quantity);
  }
  return out;
}

/** Quantas doses o stock actual dá (null = sem receita). */
export function doses(recipe: RecipeUse[], stock: Map<string, number>): number | null {
  if (!recipe.length) return null;
  return Math.min(...recipe.map((r) => Math.max(0, Math.floor((stock.get(r.itemId) ?? 0) / r.qty))));
}
