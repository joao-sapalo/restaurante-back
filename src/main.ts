import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { TenantDirectory } from './modules/tenancy/tenant-directory';
import { MEDIA_DIR, MEDIA_PREFIX } from './infrastructure/storage/media-storage';

async function bootstrap() {
  try {
    process.loadEnvFile('.env'); // Node 20.12+: em produção as variáveis vêm do ambiente
  } catch {
    /* sem .env */
  }
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL não definido (ver .env.example).');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Domínios dos frontends (menu, POS, KDS…) separados por vírgulas. Em desenvolvimento aceita qualquer porta de localhost.
  const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (!origins.length && process.env.NODE_ENV === 'production') throw new Error('CORS_ORIGINS não definido (ver .env.example).');
  const fixed = origins.length ? origins : [/^http:\/\/localhost:\d+$/];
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
  await app.listen(port);
  console.log(`API a correr na porta ${port}`);
}
bootstrap();
