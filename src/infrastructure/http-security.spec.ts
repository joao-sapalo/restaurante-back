import { describe, expect, it } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit, rateLimitsFromEnv, securityHeaders, trustProxySetting, WindowCounter } from './http-security';

function fakeRes() {
  const headers: Record<string, string> = {};
  const res = {
    headers,
    statusCode: 200,
    body: undefined as unknown,
    setHeader: (k: string, v: string) => { headers[k] = v; },
    status(code: number) { this.statusCode = code; return this; },
    json(b: unknown) { this.body = b; return this; },
  };
  return res;
}

const req = (method: string, path: string, ip = '1.2.3.4') => ({ method, path, ip, socket: {} }) as unknown as Request;

function run(mw: (req: Request, res: Response, next: NextFunction) => void, r: Request) {
  const res = fakeRes();
  let passed = false;
  mw(r, res as unknown as Response, () => { passed = true; });
  return { res, passed };
}

describe('securityHeaders', () => {
  it('põe os cabeçalhos de segurança e deixa a média ser usada por outros endereços', () => {
    const mw = securityHeaders();
    const api = run(mw, req('GET', '/menu'));
    expect(api.passed).toBe(true);
    expect(api.res.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(api.res.headers['X-Frame-Options']).toBe('DENY');
    expect(api.res.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(api.res.headers['Cross-Origin-Resource-Policy']).toBe('same-site');
    expect(run(mw, req('GET', '/media/t/x.jpg')).res.headers['Cross-Origin-Resource-Policy']).toBe('cross-origin');
  });
});

describe('WindowCounter', () => {
  it('conta por chave, bloqueia acima do limite e recomeça na janela seguinte', () => {
    const c = new WindowCounter(2, 60_000);
    expect(c.hit('a', 0)).toBe(0);
    expect(c.hit('a', 1)).toBe(0);
    expect(c.hit('a', 2)).toBeGreaterThan(0);
    expect(c.hit('b', 2)).toBe(0);
    expect(c.hit('a', 60_001)).toBe(0);
    c.prune(200_000);
    expect(c.size).toBe(0);
  });
});

describe('rateLimit', () => {
  it('trava o login ao fim de N tentativas por minuto, sem afectar outros IPs', () => {
    const mw = rateLimit({ general: 1000, login: 3, customer: 1000 });
    for (let i = 0; i < 3; i++) expect(run(mw, req('POST', '/auth/login')).passed).toBe(true);
    const blocked = run(mw, req('POST', '/auth/login'));
    expect(blocked.passed).toBe(false);
    expect(blocked.res.statusCode).toBe(429);
    expect(Number(blocked.res.headers['Retry-After'])).toBeGreaterThan(0);
    expect(run(mw, req('POST', '/auth/login', '5.6.7.8')).passed).toBe(true);
    expect(run(mw, req('GET', '/menu')).passed).toBe(true);
  });

  it('limita os pedidos do cliente na mesa e o total geral', () => {
    const mw = rateLimit({ general: 5, login: 100, customer: 2 });
    expect(run(mw, req('POST', '/tables/abc/orders')).passed).toBe(true);
    expect(run(mw, req('POST', '/tables/abc/call-waiter')).passed).toBe(true);
    expect(run(mw, req('POST', '/tables/abc/orders')).passed).toBe(false);
    expect(run(mw, req('GET', '/menu')).passed).toBe(true);
    expect(run(mw, req('GET', '/menu')).passed).toBe(true); // 5.º pedido deste IP
    expect(run(mw, req('GET', '/menu')).passed).toBe(false); // 6.º: passou o limite geral
    expect(run(mw, req('OPTIONS', '/menu')).passed).toBe(true); // pré-voo de CORS não conta
  });

  it('lê os limites e o proxy do ambiente', () => {
    expect(rateLimitsFromEnv({})).toEqual({ general: 600, login: 20, customer: 30 });
    expect(rateLimitsFromEnv({ RATE_LIMIT_LOGIN: '5', RATE_LIMIT_GENERAL: 'x' }).login).toBe(5);
    expect(trustProxySetting('')).toBe(false);
    expect(trustProxySetting('1')).toBe(1);
    expect(trustProxySetting('loopback')).toBe('loopback');
  });
});
