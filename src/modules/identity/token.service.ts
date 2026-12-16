import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface StaffClaims {
  sub: string; // id do utilizador
  tid: string; // id do tenant
  name: string;
  role: 'OWNER' | 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN';
  exp: number; // segundos desde epoch
}

export interface PlatformClaims {
  kind: 'platform';
  sub: string; // id da conta do administrador
  name: string;
  role: 'ADMIN' | 'RESELLER';
  /** Marca do revendedor (null para a equipa da plataforma) */
  bid: string | null;
  exp: number;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** JWT HS256 mínimo (sem dependências). O segredo vem de JWT_SECRET. */
@Injectable()
export class TokenService {
  private secret(): string {
    const s = process.env.JWT_SECRET;
    if (!s || s.length < 32) throw new Error('JWT_SECRET em falta ou demasiado curto (mín. 32 caracteres).');
    return s;
  }

  sign(claims: Omit<StaffClaims, 'exp'> | Omit<PlatformClaims, 'exp'>, ttlSeconds = 12 * 3600): string {
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64url(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
    const sig = createHmac('sha256', this.secret()).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${sig}`;
  }

  /** Token da equipa de um restaurante (tem tid). Um token do administrador geral nunca passa aqui. */
  verify(token: string): StaffClaims | null {
    const c = this.decode(token);
    return c && typeof c.tid === 'string' && c.kind === undefined ? (c as unknown as StaffClaims) : null;
  }

  /** Token do administrador geral. */
  verifyPlatform(token: string): PlatformClaims | null {
    const c = this.decode(token);
    return c && c.kind === 'platform' ? (c as unknown as PlatformClaims) : null;
  }

  private decode(token: string): Record<string, unknown> | null {
    const [header, payload, sig] = token.split('.');
    if (!header || !payload || !sig) return null;
    const expected = createHmac('sha256', this.secret()).update(`${header}.${payload}`).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
      return typeof claims.exp === 'number' && claims.exp > Date.now() / 1000 ? claims : null;
    } catch {
      return null;
    }
  }
}
