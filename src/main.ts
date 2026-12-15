import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { TenantDirectory } from './modules/tenancy/tenant-directory';
import { MEDIA_DIR, MEDIA_PREFIX } from './infrastructure/storage/media-storage';
import { lanAddress, rewriteLocalUrls } from './infrastructure/dev-network';
import { rateLimit, rateLimitsFromEnv, securityHeaders, trustProxySetting } from './infrastructure/http-security';

async function bootstrap() {
  try {
    process.loadEnvFile('.env'); // Node 20.12+: em produção as variáveis vêm do ambiente
  } catch {
    /* sem .env */
  }
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL não definido (ver .env.example).');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxySetting());
  // Cabeçalhos de segurança e limite de pedidos por IP antes de tudo o resto (incluindo a média)
  app.use(securityHeaders(), rateLimit(rateLimitsFromEnv()));
  // Corpos JSON pequenos: nenhum pedido da API precisa de mais (os ficheiros vão por multipart, com limite próprio)
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { limit: '20kb', extended: false });
  // Domínios dos frontends (menu, POS, KDS…) separados por vírgulas.
  // Em desenvolvimento aceita qualquer porta de localhost e dos IPs da rede local (telemóvel no mesmo Wi-Fi).
  const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (!origins.length && process.env.NODE_ENV === 'production') throw new Error('CORS_ORIGINS não definido (ver .env.example).');
  const fixed = origins.length ? origins : [/^http:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d+$/];
  // O menu de cada restaurante corre no seu endereço (sabores.marcax.ao ou domínio próprio):
  // esses endereços aceitam-se se pertencerem a um restaurante registado (HTTPS apenas).
  const directory = app.get(TenantDirectory);
  app.enableCors({
    origin: (origin, done) => {
      if (!origin || fixed.some((o) => (typeof o === 'string' ? o === origin : o.test(origin)))) return done(null, true);
      const m = /^https:\/\/([a-z0-9.-]+)$/i.exec(origin);
      if (!m) return done(null, false);
      directory.slugForHost(m[1]).then((slug) => done(null, Boolean(slug)), () => done(null, false));
    },
  });
  // Média carregada pelos restaurantes (fotos, vídeos, modelos 3D). Nomes aleatórios; nunca é HTML nem script.
  app.useStaticAssets(MEDIA_DIR, {
    prefix: MEDIA_PREFIX, index: false, dotfiles: 'deny', maxAge: '7d', immutable: true,
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  });
  const port = Number(process.env.PORT ?? 3001);
  // Fotos e vídeos gravados com localhost: devolvem-se pelo endereço por onde o pedido chegou (telemóvel na rede)
  app.use(rewriteLocalUrls());
  await app.listen(port);
  const ip = process.env.NODE_ENV === 'production' ? null : lanAddress();
  console.log(`API a correr na porta ${port}${ip ? ` · na rede local: http://${ip}:${port} (os QR abrem em http://${ip}:3000)` : ''}`);
}
bootstrap();
