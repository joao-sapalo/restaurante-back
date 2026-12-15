/** Apaga as entradas cujo prazo já passou (contadores de tentativas, bloqueios temporários). */
export function pruneExpired<V>(map: Map<string, V>, expiresAt: (v: V) => number, now = Date.now()): void {
  for (const [k, v] of map) if (expiresAt(v) <= now) map.delete(k);
}
