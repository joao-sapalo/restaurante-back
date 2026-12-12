import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  try {
    process.loadEnvFile('.env'); // Node 20.12+: em produção as variáveis vêm do ambiente
  } catch {
    /* sem .env */
  }
  if (!process.env.APP_DATABASE_URL) throw new Error('APP_DATABASE_URL não definido (ver apps/api/.env.example).');

  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: [/localhost:\d+$/] });
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
  console.log(`API a correr em http://localhost:${port}`);
}
bootstrap();
