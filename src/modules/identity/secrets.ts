import { createHash, randomBytes, randomInt } from 'node:crypto';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Código de emparelhamento da cozinha, legível (sem 0/O/1/I), ex.: 7KQM-X4TR-9WHC. Guarda-se só o SHA-256. */
export function kitchenCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/** PIN numérico aleatório (o do dono tem 6 dígitos). */
export function newPin(digits = 6): string {
  return String(randomInt(10 ** (digits - 1), 10 ** digits));
}

/** Palavra-passe temporária forte, fácil de ditar: 4 blocos de 4 (ex.: k7qm-x4tr-9whc-p2nd). */
export function tempPassword(): string {
  return kitchenCode().toLowerCase() + '-' + Array.from({ length: 4 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('');
}

/** Token do QR de uma mesa: 128 bits aleatórios em hex. */
export const tableToken = () => randomBytes(16).toString('hex');
