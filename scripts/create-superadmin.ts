/**
 * Cria (ou repõe) o administrador geral da plataforma a partir do .env:
 *
 *   SUPERADMIN_EMAIL=...      SUPERADMIN_PASSWORD=...      (SUPERADMIN_NAME opcional)
 *   pnpm superadmin
 *
 * É uma conta ADMIN do portal: entra no portal e, com o mesmo e-mail e palavra-passe,
 * na caixa e no ecrã da cozinha de QUALQUER restaurante, como dono.
 * A palavra-passe nunca é escrita no terminal.
 */
import { PrismaClient } from '@prisma/client';
import { hashPin } from '../src/modules/identity/pin-hasher';

(async () => {
  const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD;
  const name = process.env.SUPERADMIN_NAME?.trim() || 'Administrador MesaViva';
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !password) {
    console.error('Defina SUPERADMIN_EMAIL e SUPERADMIN_PASSWORD no .env.');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    const passwordHash = await hashPin(password);
    await prisma.platformUser.upsert({
      where: { email },
      update: { name, role: 'ADMIN', brandId: null, passwordHash, active: true },
      create: { email, name, role: 'ADMIN', passwordHash },
    });
    console.log(`Administrador pronto: ${email}`);
  } finally {
    await prisma.$disconnect();
  }
})();
