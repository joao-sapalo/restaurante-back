/**
 * Dados de demonstração: dois restaurantes, para provar o isolamento entre tenants.
 * Corre como dono da base; como o RLS está em FORCE, cada tenant é inserido com app.tenant_id definido.
 */
import { PrismaClient } from '@prisma/client';
import { createHash, randomInt } from 'node:crypto';
import { writeFileSync } from 'node:fs';

/** Código de emparelhamento legível (sem 0/O/1/I), ex.: 7KQM-X4TR-9WHC. */
function kitchenCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const KITCHEN_CODES_FILE = '.kitchen-codes.local.json';

const prisma = new PrismaClient();

type SeedDish = { name: string; description: string; price: number; allergens?: string[]; available?: boolean; modelGlbUrl?: string };
type SeedTenant = { slug: string; name: string; themeId: string; tables: string[]; menu: Record<string, SeedDish[]> };

const TENANTS: SeedTenant[] = [
  {
    slug: 'demo', name: 'Sabores da Banda', themeId: 't01', tables: ['mesa-1', 'mesa-2', 'mesa-3', 'mesa-4', 'mesa-5'],
    menu: {
      Pratos: [
        // Modelo de EXEMPLO (não é um prato): só para testar o AR até haver modelos reais.
        { name: 'Muamba de Galinha', description: 'Galinha em molho de dendém com quiabos, servida com funge.', price: 850000, modelGlbUrl: 'https://modelviewer.dev/shared-assets/models/Astronaut.glb' },
        { name: 'Calulu de Peixe', description: 'Peixe seco e fresco com legumes e óleo de palma.', price: 920000, allergens: ['peixe'] },
      ],
      Sobremesas: [{ name: 'Doce de Ginguba', description: 'Doce tradicional de amendoim.', price: 300000, allergens: ['amendoim'] }],
      Bebidas: [{ name: 'Sumo de Múcua', description: 'Fruto do embondeiro, natural.', price: 150000, allergens: ['leite'], available: false }],
    },
  },
  {
    slug: 'marisqueira', name: 'Marisqueira da Ilha', themeId: 't02', tables: ['mesa-1', 'mesa-2'],
    menu: {
      Mariscos: [
        { name: 'Lagosta Grelhada', description: 'Lagosta da costa com manteiga de alho.', price: 2500000, allergens: ['marisco'] },
        { name: 'Gambas ao Alho', description: 'Gambas salteadas com alho e piri-piri.', price: 1200000, allergens: ['marisco'] },
      ],
      Bebidas: [{ name: 'Cuca', description: 'Cerveja nacional, 33 cl.', price: 80000 }],
    },
  },
];

async function main() {
  const codes: Record<string, string> = {};
  for (const t of TENANTS) {
    const code = kitchenCode();
    codes[t.slug] = code;
    const tenant = await prisma.tenant.upsert({
      where: { slug: t.slug },
      update: { name: t.name, themeId: t.themeId, kitchenTokenHash: sha256(code.toUpperCase()) },
      create: { slug: t.slug, name: t.name, themeId: t.themeId, kitchenTokenHash: sha256(code.toUpperCase()) },
    });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      // Reset dos dados de demonstração do tenant (pedidos incluídos)
      await tx.order.deleteMany({});
      await tx.category.deleteMany({});
      await tx.diningTable.deleteMany({});

      await tx.diningTable.createMany({ data: t.tables.map((token, i) => ({ tenantId: tenant.id, token, label: `Mesa ${i + 1}` })) });

      let cPos = 0;
      for (const [categoryName, dishes] of Object.entries(t.menu)) {
        const category = await tx.category.create({ data: { tenantId: tenant.id, name: categoryName, position: cPos++ } });
        await tx.dish.createMany({
          data: dishes.map((d, i) => ({
            tenantId: tenant.id, categoryId: category.id, position: i, name: d.name, description: d.description, price: d.price,
            allergens: d.allergens ?? [], available: d.available ?? true, modelGlbUrl: d.modelGlbUrl,
          })),
        });
      }
    });
    console.log(`Seed: ${t.name} (${t.slug})`);
  }
  // Códigos de desenvolvimento para emparelhar o ecrã da cozinha (ficheiro no .gitignore).
  writeFileSync(KITCHEN_CODES_FILE, JSON.stringify(codes, null, 2));
  console.log(`Códigos da cozinha guardados em apps/api/${KITCHEN_CODES_FILE}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
