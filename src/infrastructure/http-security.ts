import type { NextFunction, Request, Response } from 'express';

const isProduction = () => process.env.NODE_ENV === 'production';

/**
 * Cabeçalhos de segurança de todas as respostas da API (o mesmo que o helmet faz, sem dependência).
 * A API só devolve JSON e média: não precisa de correr scripts nem de ser mostrada dentro de outra página.
 */
export function securityHeaders() {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // A média (fotos, vídeos, 3D) é mostrada pelo menu, que está noutro endereço
    res.setHeader('Cross-Origin-Resource-Policy', req.path.startsWith('/media/') ? 'cross-origin' : 'same-site');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    if (isProduction()) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}

interface Bucket { count: number; resetAt: number }

/** Contador por janela fixa, com limpeza periódica para a memória não crescer sem limite. */
export class WindowCounter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly limit: number, private readonly windowMs: number) {
    setInterval(() => this.prune(), Math.max(windowMs, 30_000)).unref();
  }

  /** Conta um pedido. Devolve os segundos de espera se passou o limite, ou 0. */
  hit(key: string, now = Date.now()): number {
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(key, b);
    }
    b.count++;
    return b.count > this.limit ? Math.ceil((b.resetAt - now) / 1000) : 0;
  }

  prune(now = Date.now()) {
    for (const [k, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(k);
  }

  get size() {
    return this.buckets.size;
  }
}

export interface RateLimits {
  /** Pedidos por minuto e por IP, em toda a API */
  general: number;
  /** Pedidos por minuto e por IP nas entradas (login) */
  login: number;
  /** Pedidos por minuto e por IP nas acções do cliente na mesa (pedir, chamar, pedir a conta) */
  customer: number;
}

const LOGIN = /^\/(auth\/login|auth\/admin\/enter|platform\/auth\/login)\/?$/;
const CUSTOMER_WRITE = /^\/tables\/[^/]+\/(orders|call-waiter|request-bill)\/?$/;

/**
 * Limite de pedidos por IP. Trava ataques de força bruta, robôs e inundações simples vindas de poucos endereços.
 * Um ataque DDoS a sério (milhares de endereços) pára-se antes de chegar aqui: Cloudflare ou o fornecedor do servidor.
 */
export function rateLimit(limits: RateLimits) {
  const general = new WindowCounter(limits.general, 60_000);
  const login = new WindowCounter(limits.login, 60_000);
  const customer = new WindowCounter(limits.customer, 60_000);
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    let wait = general.hit(ip);
    if (!wait && req.method === 'POST' && LOGIN.test(req.path)) wait = login.hit(ip);
    if (!wait && req.method === 'POST' && CUSTOMER_WRITE.test(req.path)) wait = customer.hit(ip);
    if (!wait) return next();
    res.setHeader('Retry-After', String(wait));
    res.status(429).json({ statusCode: 429, message: 'Demasiados pedidos. Aguarde um pouco e tente de novo.' });
  };
}

/** Limites a partir do ambiente (RATE_LIMIT_GENERAL, RATE_LIMIT_LOGIN, RATE_LIMIT_CUSTOMER), com valores por omissão. */
export function rateLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimits {
  const num = (v: string | undefined, d: number) => (v && Number(v) > 0 ? Math.floor(Number(v)) : d);
  return {
    general: num(env.RATE_LIMIT_GENERAL, 600),
    login: num(env.RATE_LIMIT_LOGIN, 20),
    customer: num(env.RATE_LIMIT_CUSTOMER, 30),
  };
}

/**
 * Atrás de um proxy (Nginx, Cloudflare, balanceador), o IP do cliente vem no X-Forwarded-For.
 * Sem isto, todos os pedidos parecem vir do proxy: o limite e os bloqueios do login apanhariam toda a gente.
 * TRUST_PROXY: número de proxies à frente da API (ex.: 1), ou uma lista de IPs/sub-redes. Vazio = nenhum.
 */
export function trustProxySetting(value = process.env.TRUST_PROXY): number | string | false {
  const v = value?.trim();
  if (!v) return false;
  return /^\d+$/.test(v) ? Number(v) : v;
}
