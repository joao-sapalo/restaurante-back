/**
 * Portal do revendedor contra o Postgres real (precisa de `pnpm db:deploy` + `pnpm db:seed`).
 * - criar um restaurante deixa tudo pronto: dono com PIN, código da cozinha, mesas com QR, menu de exemplo;
 * - o revendedor só toca nos restaurantes da sua marca;
 * - suspender bloqueia o restaurante; reactivar devolve-o;
 * - o endereço (domínio da marca ou próprio) leva ao restaurante certo.
 * Os restaurantes de teste são apagados no fim (com o dono da base: a API não tem permissão para apagar restaurantes).
 */
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { verifyPin } from '../src/modules/identity/pin-hasher';
import { sha256 } from '../src/modules/identity/secrets';
import type { PlatformClaims } from '../src/modules/identity/token.service';
import { NewTenantBody, ProvisioningService } from '../src/modules/platform/provisioning.service';
import { TenantDirectory } from '../src/modules/tenancy/tenant-directory';

try {
  process.loadEnvFile('.env');
} catch {
  /* sem .env */
}
const hasDb = Boolean(process.env.APP_DATABASE_URL && process.env.DATABASE_URL);

describe.skipIf(!hasDb)('Portal: criar e gerir restaurantes (base real)', () => {
  let prisma: PrismaService;
  let owner: PrismaClient;
  let directory: TenantDirectory;
  let svc: ProvisioningService;
  let brasa: { id: string; domain: string | null };
  let noir: { id: string };
  const created: string[] = [];
  const suffix = Date.now().toString(36);
  const reseller = (bid: string): PlatformClaims => ({ kind: 'platform', sub: 'teste', name: 'Teste', role: 'RESELLER', bid, exp: 0 });

  beforeAll(async () => {
    prisma = new PrismaService();
    owner = new PrismaClient();
    directory = new TenantDirectory(prisma);
    svc = new ProvisioningService(prisma, directory);
    brasa = await prisma.brand.findUniqueOrThrow({ where: { slug: 'brasa' }, select: { id: true, domain: true } });
    noir = await prisma.brand.findUniqueOrThrow({ where: { slug: 'noir' }, select: { id: true } });
  });

  afterAll(async () => {
    if (owner) {
      await owner.brand.update({ where: { id: brasa.id }, data: { domain: brasa.domain } });
      if (created.length) await owner.tenant.deleteMany({ where: { id: { in: created } } });
      await owner.$disconnect();
    }
    await prisma?.$disconnect();
  });

  it('cria o restaurante pronto a usar e guarda só hashes dos segredos', async () => {
    const input = NewTenantBody.parse({ name: 'Teste Portal', slug: `tp-${suffix}`, contactName: 'Dono Teste', tables: 4, sampleMenu: true });
    const r = await svc.create(input, reseller(brasa.id));
    created.push(r.tenant.id);
    expect(r.credentials.ownerPin).toMatch(/^\d{6}$/);
    expect(r.tables).toHaveLength(4);

    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: r.tenant.id } });
    expect(t.brandId).toBe(brasa.id);
    expect(t.kitchenTokenHash).toBe(sha256(r.credentials.kitchenCode));
    const data = await prisma.withTenant(t.id, async (tx) => ({
      staff: await tx.staffUser.findMany(),
      tables: await tx.diningTable.findMany(),
      dishes: await tx.dish.count(),
    }));
    expect(data.staff).toHaveLength(1);
    expect(data.staff[0].role).toBe('OWNER');
    expect(data.staff[0].pinHash).not.toContain(r.credentials.ownerPin);
    expect(await verifyPin(r.credentials.ownerPin, data.staff[0].pinHash)).toBe(true);
    expect(new Set(data.tables.map((m) => m.token)).size).toBe(4);
    expect(data.tables.every((m) => /^[0-9a-f]{32}$/.test(m.token))).toBe(true);
    expect(data.dishes).toBe(4);
  });

  it('recusa endereço repetido ou reservado', async () => {
    const dup = NewTenantBody.parse({ name: 'Outro', slug: `tp-${suffix}`, contactName: 'Fulano', tables: 0 });
    await expect(svc.create(dup, reseller(brasa.id))).rejects.toThrow(/já está a ser usado/);
    const reserved = NewTenantBody.parse({ name: 'Outro', slug: 'portal', contactName: 'Fulano', tables: 0 });
    await expect(svc.create(reserved, reseller(brasa.id))).rejects.toThrow(/reservado/);
  });

  it('o revendedor de outra marca não encontra o restaurante', async () => {
    await expect(svc.find(created[0], reseller(noir.id))).rejects.toThrow(/não encontrado/);
    await expect(svc.resetOwnerPin(created[0], reseller(noir.id))).rejects.toThrow(/não encontrado/);
  });

  it('suspende e reactiva', async () => {
    const slug = `tp-${suffix}`;
    await svc.setStatus(created[0], true, 'Teste', reseller(brasa.id));
    expect((await directory.bySlugCached(slug))?.status).toBe('SUSPENDED');
    await svc.setStatus(created[0], false, null, reseller(brasa.id));
    expect((await directory.bySlugCached(slug))?.status).toBe('ACTIVE');
  });

  it('encontra o restaurante pelo endereço', async () => {
    const slug = `tp-${suffix}`;
    await owner.brand.update({ where: { id: brasa.id }, data: { domain: `brasa-${suffix}.test` } });
    directory.invalidate();
    expect(await directory.slugForHost(`${slug}.brasa-${suffix}.test`)).toBe(slug);
    expect(await directory.slugForHost(`${slug.toUpperCase()}.BRASA-${suffix}.TEST:443`)).toBe(slug);
    expect(await directory.slugForHost(`marisqueira.brasa-${suffix}.test`)).toBeNull(); // marisqueira é de outra marca
    expect(await directory.slugForHost(`www.brasa-${suffix}.test`)).toBeNull();
    await owner.tenant.update({ where: { id: created[0] }, data: { domain: `menu.${suffix}.test` } });
    directory.invalidate();
    expect(await directory.slugForHost(`menu.${suffix}.test`)).toBe(slug);
  });

  it('novo PIN do dono invalida o anterior', async () => {
    const before = await prisma.withTenant(created[0], (tx) => tx.staffUser.findFirstOrThrow({ where: { role: 'OWNER' } }));
    const { ownerPin } = await svc.resetOwnerPin(created[0], reseller(brasa.id));
    const after = await prisma.withTenant(created[0], (tx) => tx.staffUser.findFirstOrThrow({ where: { role: 'OWNER' } }));
    expect(after.pinHash).not.toBe(before.pinHash);
    expect(await verifyPin(ownerPin, after.pinHash)).toBe(true);
  });
});
