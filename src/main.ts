import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { MEDIA_DIR, MEDIA_PREFIX } from './infrastructure/storage/media-storage';

async function bootstrap() {
  try {
    process.loadEnvFile('.env'); // Node 20.12+: em produção as variáveis vêm do ambiente
  } catch {
    /* sem .env */
  }
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL não definido (ver apps/api/.env.example).');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({ origin: [/localhost:\d+$/] });
  // Média carregada pelos restaurantes (fotos, vídeos, modelos 3D). Nomes aleatórios; nunca é HTML nem script.
  app.useStaticAssets(MEDIA_DIR, {
    prefix: MEDIA_PREFIX, index: false, dotfiles: 'deny', maxAge: '7d', immutable: true,
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  });
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
  console.log(`API a correr em http://localhost:${port}`);
}
bootstrap();
