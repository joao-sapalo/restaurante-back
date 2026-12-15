import { networkInterfaces } from 'node:os';
import type { NextFunction, Request, Response } from 'express';

/**
 * Desenvolvimento na rede local: abrir o menu (e o resto) num telemóvel ligado à mesma rede Wi-Fi que o computador.
 * Nada disto corre em produção, onde os endereços vêm dos domínios das marcas e do CORS_ORIGINS.
 */

export const isProduction = () => process.env.NODE_ENV === 'production';

/** Endereços privados da rede local (RFC 1918) e o próprio computador. */
export const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/;
const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
/** Placas virtuais (Hyper-V, WSL, VirtualBox, VMware, Docker) não são a rede onde está o telemóvel. */
const VIRTUAL = /vethernet|virtualbox|vmware|wsl|hyper-v|docker|loopback|vbox|tailscale|zerotier/i;

let cached: string | null | undefined;
/** IP do computador na rede local (ex.: 192.168.0.120). LAN_IP no .env força um valor. */
export function lanAddress(): string | null {
  if (process.env.LAN_IP) return process.env.LAN_IP;
  if (cached !== undefined) return cached;
  const found: Array<{ name: string; address: string }> = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && PRIVATE_IPV4.test(a.address) && !VIRTUAL.test(name)) found.push({ name, address: a.address });
    }
  }
  // Wi-Fi primeiro (é onde costuma estar o telemóvel), depois cabo
  found.sort((x, y) => Number(/wi-?fi|wlan|wireless/i.test(y.name)) - Number(/wi-?fi|wlan|wireless/i.test(x.name)));
  cached = found[0]?.address ?? null;
  return cached;
}

/**
 * Em desenvolvimento troca "localhost" pelo IP da rede, para o QR abrir no telemóvel.
 * Um endereço que já não seja localhost (ex.: MENU_DEV_URL=http://192.168.1.50:3000) fica como está.
 */
export function reachable(url: string): string {
  if (isProduction()) return url;
  const ip = lanAddress();
  return ip ? url.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/, `$1${ip}`) : url;
}

/**
 * Em desenvolvimento, as fotos e vídeos ficam gravados com o endereço da API em localhost
 * (às vezes noutra porta, de testes antigos). Nas respostas JSON trocam-se pelo endereço
 * por onde o pedido chegou: o IP da rede no telemóvel, localhost:3001 no computador.
 */
const LOCAL_MEDIA = /http:\/\/(?:localhost|127\.0\.0\.1):\d+\/media\//g;
export function rewriteLocalUrls() {
  return (req: Request, res: Response, next: NextFunction) => {
    const host = req.headers.host ?? '';
    if (isProduction() || !LOCAL_HOST_RE.test(host.replace(/:\d+$/, ''))) return next();
    const original = res.json.bind(res);
    res.json = (body: unknown) => {
      if (body === undefined) return original(body);
      const json = JSON.stringify(body);
      const fixed = json.replace(LOCAL_MEDIA, `http://${host}/media/`);
      return original(fixed === json ? body : JSON.parse(fixed));
    };
    next();
  };
}
