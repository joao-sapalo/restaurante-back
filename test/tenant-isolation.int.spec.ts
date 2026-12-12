/**
 * Teste de integração contra o Postgres real (precisa de `pnpm db:migrate` + `pnpm db:seed`).
 * Prova que o RLS isola os restaurantes mesmo quando a query NÃO filtra por tenant_id.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';

try {
  process.loadEnvFile('.env');
} catch {
  /* sem .env */
}
const hasDb = Boolean(process.env.APP_DATABASE_URL);

describe.skipIf(!hasDb)('Isolamento entre tenants (RLS)', () => {
  let prisma: PrismaService;
  let demoId: string;
  let otherId: string;

  beforeAll(async () => {
    prisma = new PrismaService();
    const tenants = await prisma.tenant.findMany({ where: { slug: { in: ['demo', 'marisqueira'] } } });
    demoId = tenants.find((t) => t.slug === 'demo')!.id;
    otherId = tenants.find((t) => t.slug === 'marisqueira')!.id;
  });

  afterAll(() => prisma?.$disconnect());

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
