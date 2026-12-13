/**
 * Cria (ou repõe a palavra-passe de) uma conta do portal. Serve sobretudo para a PRIMEIRA conta da plataforma,
 * porque as seguintes criam-se no próprio portal.
 *
 *   pnpm portal:user --email pessoa@empresa.ao --name "Nome" [--brand brasa]
 *
 * Sem --brand cria uma conta da plataforma (ADMIN); com --brand, um revendedor dessa marca.
 * A palavra-passe temporária é gerada aqui e escrita em .portal-accounts.local.json (fora do git).
 * Não aparece no terminal. A pessoa muda-a no portal depois de entrar.
 */
import { PrismaClient } from '@prisma/client';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hashPin } from '../src/modules/identity/pin-hasher';
import { tempPassword } from '../src/modules/identity/secrets';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

(async () => {
  const email = arg('email')?.trim().toLowerCase();
  const name = arg('name')?.trim();
  const brandSlug = arg('brand');
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) {
    console.error('Uso: pnpm portal:user --email pessoa@empresa.ao --name "Nome" [--brand slug-da-marca]');
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    let brandId: string | null = null;
    if (brandSlug) {
      const b = await prisma.brand.findUnique({ where: { slug: brandSlug } });
      if (!b) throw new Error(`Marca não encontrada: ${brandSlug}`);
      brandId = b.id;
    }
    const password = tempPassword();
    const passwordHash = await hashPin(password);
    const role = brandId ? 'RESELLER' : 'ADMIN';
    await prisma.platformUser.upsert({ where: { email }, update: { name, role, brandId, passwordHash, active: true }, create: { email, name, role, brandId, passwordHash } });
    const file = '.portal-accounts.local.json';
    const all: Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    all[email] = { name, role, brand: brandSlug ?? null, password };
    writeFileSync(file, JSON.stringify(all, null, 2));
    console.log(`Conta ${role === 'ADMIN' ? 'da plataforma' : `de revendedor (${brandSlug})`} pronta: ${email}. Palavra-passe temporária em ${file}.`);
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
