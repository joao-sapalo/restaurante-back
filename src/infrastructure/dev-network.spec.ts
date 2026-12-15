import { afterEach, describe, expect, it } from 'vitest';
import { reachable, rewriteLocalUrls } from './dev-network';

describe('rede local em desenvolvimento', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('o QR troca localhost pelo IP da rede', () => {
    process.env.LAN_IP = '192.168.0.120';
    expect(reachable('http://localhost:3000')).toBe('http://192.168.0.120:3000');
    expect(reachable('http://192.168.1.50:3000')).toBe('http://192.168.1.50:3000'); // já escolhido à mão
    expect(reachable('https://sabores.marcax.ao')).toBe('https://sabores.marcax.ao');
  });

  it('em produção não mexe no endereço', () => {
    process.env.LAN_IP = '192.168.0.120';
    process.env.NODE_ENV = 'production';
    expect(reachable('http://localhost:3000')).toBe('http://localhost:3000');
  });

  const run = (host: string, body: unknown) => {
    let sent: unknown;
    const res = { json: (b: unknown) => (sent = b) } as never as { json(b: unknown): unknown };
    rewriteLocalUrls()({ headers: { host } } as never, res as never, () => {});
    res.json(body);
    return sent;
  };
  const body = { imageUrl: 'http://localhost:3001/media/t/a.jpg', old: 'http://localhost:3011/media/t/b.jpg', site: 'http://localhost:3000/t/x' };

  it('pedido pelo IP da rede: as fotos voltam com esse IP', () => {
    expect(run('192.168.0.120:3001', body)).toEqual({ imageUrl: 'http://192.168.0.120:3001/media/t/a.jpg', old: 'http://192.168.0.120:3001/media/t/b.jpg', site: 'http://localhost:3000/t/x' });
  });

  it('no computador, fotos de outra porta passam para a API actual', () => {
    expect(run('localhost:3001', body)).toEqual({ ...body, old: 'http://localhost:3001/media/t/b.jpg' });
  });

  it('pedido por um domínio público: fica igual', () => {
    expect(run('api.mesaviva.ao', body)).toEqual(body);
  });
});
