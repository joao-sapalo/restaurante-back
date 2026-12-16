/**
 * Teste de integração contra o Postgres real (precisa de `pnpm db:migrate` + `pnpm db:seed`; cria um segundo restaurante temporário).
 * Prova que o RLS isola os restaurantes mesmo quando a query NÃO filtra por tenant_id.
 */
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

try {
  process.loadEnvFile('.env');
} catch {
  /* sem .env */
}
const hasDb = Boolean(process.env.APP_DATABASE_URL && process.env.DATABASE_URL);

describe.skipIf(!hasDb)('Isolamento entre tenants (RLS)', () => {
  let prisma: PrismaService;
  let demoId: string;
  let otherId: string;
  let owner: PrismaClient;

  beforeAll(async () => {
    prisma = new PrismaService();
    owner = new PrismaClient();
    demoId = (await prisma.tenant.findUniqueOrThrow({ where: { slug: 'abt-restaurante' } })).id;
    // Segundo restaurante temporário, com um prato, apagado no fim
    otherId = (await owner.tenant.create({ data: { slug: `teste-rls-${Date.now().toString(36)}`, name: 'Restaurante de teste' } })).id;
    await owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${otherId}, true)`;
      const c = await tx.category.create({ data: { tenantId: otherId, name: 'Teste' } });
      await tx.dish.create({ data: { tenantId: otherId, categoryId: c.id, name: 'Prato de teste', price: 1 } });
    });
  });

  afterAll(async () => {
    if (owner && otherId) await owner.tenant.delete({ where: { id: otherId } }).catch(() => undefined);
    await owner?.$disconnect();
    await prisma?.$disconnect();
  });

  it('cada tenant só vê os seus pratos, sem filtro na query', async () => {
    const demo = await prisma.withTenant(demoId, (tx) => tx.dish.findMany());
    const other = await prisma.withTenant(otherId, (tx) => tx.dish.findMany());
    expect(demo.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);
    expect(demo.every((d) => d.tenantId === demoId)).toBe(true);
    expect(other.every((d) => d.tenantId === otherId)).toBe(true);
  });

  it('sem tenant definido não vê nada', async () => {
    expect(await prisma.dish.findMany()).toHaveLength(0);
    expect(await prisma.order.findMany()).toHaveLength(0);
  });

  it('não consegue inserir dados noutro tenant', async () => {
    const otherCategory = await prisma.withTenant(otherId, (tx) => tx.category.findFirstOrThrow());
    await expect(
      prisma.withTenant(demoId, (tx) =>
        tx.dish.create({ data: { tenantId: otherId, categoryId: otherCategory.id, name: 'Intruso', price: 1 } }),
      ),
    ).rejects.toThrow();
  });

  it('o papel da API não é superuser nem tem BYPASSRLS', async () => {
    const [role] = await prisma.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});
