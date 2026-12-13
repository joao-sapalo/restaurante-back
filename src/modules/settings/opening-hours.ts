import { z } from 'zod';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'hora no formato HH:MM');

/** Um dia: aberto das `open` às `close`. Se `close` ≤ `open`, fecha no dia seguinte (ex.: 18:00 → 02:00). */
export const DayHoursSchema = z.object({ open: HHMM, close: HHMM }).nullable();

/** Sete dias, segunda primeiro. `null` num dia = fechado. */
export const OpeningHoursSchema = z.object({ days: z.array(DayHoursSchema).length(7) });
export type OpeningHours = z.infer<typeof OpeningHoursSchema>;

/** Angola não muda a hora: é sempre UTC+1. */
const ANGOLA_OFFSET_MIN = 60;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** O horário guardado é válido? (o JSON pode ter sido escrito por versões antigas) */
export function readHours(raw: unknown): OpeningHours | null {
  const r = OpeningHoursSchema.safeParse(raw);
  return r.success ? r.data : null;
}

/**
 * O restaurante aceita pedidos neste instante?
 * Sem horário definido está sempre aberto. Um horário que passa da meia-noite conta no dia em que abriu.
 */
export function isOpenAt(raw: unknown, at: Date = new Date()): boolean {
  const hours = readHours(raw);
  if (!hours) return true;
  const local = new Date(at.getTime() + ANGOLA_OFFSET_MIN * 60_000);
  const day = (local.getUTCDay() + 6) % 7; // 0 = segunda
  const now = local.getUTCHours() * 60 + local.getUTCMinutes();

  const today = hours.days[day];
  if (today) {
    const o = minutes(today.open);
    const c = minutes(today.close);
    if (c > o ? now >= o && now < c : now >= o) return true;
  }
  // Parte do horário de ontem que passou da meia-noite
  const yesterday = hours.days[(day + 6) % 7];
  if (yesterday) {
    const o = minutes(yesterday.open);
    const c = minutes(yesterday.close);
    if (c <= o && now < c) return true;
  }
  return false;
}
