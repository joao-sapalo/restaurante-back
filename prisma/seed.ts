/**
 * Dados de demonstração: 3 marcas white-label, 2 restaurantes, planta da sala, menu e equipa.
 * Corre como dono da base; como o RLS está em FORCE, cada tenant é escrito com app.tenant_id definido.
 * Gera códigos/PINs de TESTE em ficheiros locais (fora do git).
 */
import { PrismaClient, type StaffRole } from '@prisma/client';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hashPin } from '../src/modules/identity/pin-hasher';
import { tempPassword } from '../src/modules/identity/secrets';

const prisma = new PrismaClient();
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

/** Código de emparelhamento legível (sem 0/O/1/I), ex.: 7KQM-X4TR-9WHC. */
function kitchenCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

// ---------- Marcas (design tokens) ----------
const BRANDS = {
  brasa: {
    name: 'Brasa',
    tokens: {
      font: '"Plus Jakarta Sans", system-ui, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap',
      primary: '#C2410C', primaryText: '#9A3412', onPrimary: '#FFFFFF', bg: '#FAF7F2', surface: '#FFFFFF', floor: '#F3EEE6',
      text: '#1C1917', muted: '#57534E', line: '#E7E0D6', soft: '#FFEDD5', rail: '#1C1917', railText: '#E7E5E4', radius: '10px', dark: false, chart1: '#C2410C', chart2: '#3B6FB6',
      glyph: 'M12 3c1 3 4 4 4 8a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-7Z',
    },
  },
  mare: {
    name: 'Maré',
    tokens: {
      font: '"DM Sans", system-ui, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;600;700;800&display=swap',
      primary: '#0F766E', primaryText: '#115E59', onPrimary: '#FFFFFF', bg: '#F1F6F5', surface: '#FFFFFF', floor: '#E6EFED',
      text: '#0F1F1E', muted: '#4A5E5C', line: '#D5E3E1', soft: '#CCFBF1', rail: '#0B3B38', railText: '#D7EBE8', radius: '16px', dark: false, chart1: '#0D9488', chart2: '#D97706',
      glyph: 'M3 15c2 0 2-2 4.5-2S10 15 12 15s2.5-2 4.5-2S19 15 21 15M3 9c2 0 2-2 4.5-2S10 9 12 9s2.5-2 4.5-2S19 9 21 9',
    },
  },
  noir: {
    name: 'Noir',
    tokens: {
      font: 'Manrope, system-ui, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Manrope:wght@400;600;700;800&display=swap',
      primary: '#D4A24C', primaryText: '#E9C27A', onPrimary: '#1A1300', bg: '#0E0E10', surface: '#18181B', floor: '#131316',
      text: '#FAFAFA', muted: '#A1A1AA', line: '#2A2A2E', soft: '#2A2418', rail: '#09090B', railText: '#D4D4D8', radius: '6px', dark: true, chart1: '#C08A35', chart2: '#7C8CF0',
      glyph: 'M12 3l2.5 5.5L20 9l-4 4 1 6-5-3-5 3 1-6-4-4 5.5-.5Z',
    },
  },
  // As 6 marcas seguintes completam a gama (ver as propostas visuais); ainda sem restaurante de demonstração.
  savana: {
    name: 'Savana',
    tokens: { font: 'Fraunces, Georgia, serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700&display=swap', primary: '#4D6B1F', primaryText: '#3F5A17', onPrimary: '#FFFFFF', bg: '#F7F5EE', surface: '#FFFFFF', floor: '#EFEBDF', text: '#1F2416', muted: '#5B6150', line: '#E2DDCC', soft: '#ECF1DC', rail: '#1F2A12', railText: '#E4E9D6', radius: '4px', dark: false, chart1: '#4D7C0F', chart2: '#8B5CF6', glyph: 'M5 19c0-8 6-14 14-14 0 8-6 14-14 14ZM5 19l7-7' },
  },
  mucua: {
    name: 'Múcua',
    tokens: { font: 'Poppins, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap', primary: '#BE185D', primaryText: '#9D174D', onPrimary: '#FFFFFF', bg: '#FFF7FB', surface: '#FFFFFF', floor: '#FCE7F3', text: '#2A1020', muted: '#6B4A5C', line: '#F5D0E3', soft: '#FCE7F3', rail: '#4A0D2B', railText: '#FBE4F0', radius: '18px', dark: false, chart1: '#BE185D', chart2: '#0891B2', glyph: 'M12 8a6 6 0 1 0 0 12 6 6 0 0 0 0-12ZM12 8c0-3 2-5 5-5-1 3-3 5-5 5Z' },
  },
  cacimbo: {
    name: 'Cacimbo',
    tokens: { font: 'Inter, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap', primary: '#18181B', primaryText: '#18181B', onPrimary: '#FFFFFF', bg: '#FAFAFA', surface: '#FFFFFF', floor: '#F4F4F5', text: '#18181B', muted: '#52525B', line: '#E4E4E7', soft: '#F4F4F5', rail: '#FFFFFF', railText: '#3F3F46', radius: '8px', dark: false, chart1: '#2563EB', chart2: '#EA580C', glyph: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM8 12h8' },
  },
  kianda: {
    name: 'Kianda',
    tokens: { font: 'Archivo, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;700;800&display=swap', primary: '#1D4ED8', primaryText: '#1E40AF', onPrimary: '#FFFFFF', bg: '#F5F7FF', surface: '#FFFFFF', floor: '#E8EDFF', text: '#0B1437', muted: '#475077', line: '#D9E0FA', soft: '#FEF3C7', rail: '#0B1B4D', railText: '#DCE4FF', radius: '12px', dark: false, chart1: '#1D4ED8', chart2: '#C2410C', glyph: 'M13 2 4 14h7l-1 8 9-12h-7Z' },
  },
  quitanda: {
    name: 'Quitanda',
    tokens: { font: 'Lora, Georgia, serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Lora:wght@400;600;700&display=swap', primary: '#7C4A2D', primaryText: '#6B3F26', onPrimary: '#FFFFFF', bg: '#FBF6EF', surface: '#FFFFFF', floor: '#F3EADD', text: '#2B1D14', muted: '#6B5646', line: '#EADFCF', soft: '#F5E6D3', rail: '#2B1D14', railText: '#F1E4D3', radius: '10px', dark: false, chart1: '#A0522D', chart2: '#0D9488', glyph: 'M5 9h11v5a5 5 0 0 1-10 0ZM16 10h2a2 2 0 0 1 0 4h-2M8 3v3M12 3v3' },
  },
  mulemba: {
    name: 'Mulemba',
    tokens: { font: 'Nunito, sans-serif', fontUrl: 'https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&display=swap', primary: '#6D28D9', primaryText: '#5B21B6', onPrimary: '#FFFFFF', bg: '#F8F6FF', surface: '#FFFFFF', floor: '#EFEAFE', text: '#1E1336', muted: '#5A4D78', line: '#E2DBF8', soft: '#EDE9FE', rail: '#2E1065', railText: '#E9E3FF', radius: '20px', dark: false, chart1: '#7C3AED', chart2: '#0D9488', glyph: 'M12 21v-7M12 14c-4 0-7-2-7-5a5 5 0 0 1 4-5 4 4 0 0 1 6 0 5 5 0 0 1 4 5c0 3-3 5-7 5Z' },
  },
} as const;

// ---------- Restaurantes ----------
type SeedOptionGroup = { name: string; required: boolean; max: number; options: Array<{ label: string; price: number }> };
type SeedDish = { name: string; description?: string; price: number; allergens?: string[]; available?: boolean; modelGlbUrl?: string; prepMinutes?: number; optionGroups?: SeedOptionGroup[] };
type SeedTable = { n: number; zone: string; x: number; y: number; w: number; h: number; seats: number; round?: boolean };
type SeedTenant = { slug: string; name: string; brand: keyof typeof BRANDS; tables: SeedTable[]; menu: Record<string, SeedDish[]>; staff: Array<{ name: string; role: StaffRole }> };

const sq = 132, rd = 112;
const DEMO_TABLES: SeedTable[] = [
  { n: 1, zone: 'Sala principal', x: 40, y: 36, w: rd, h: rd, seats: 2, round: true },
  { n: 2, zone: 'Sala principal', x: 196, y: 36, w: rd, h: rd, seats: 2, round: true },
  { n: 3, zone: 'Sala principal', x: 352, y: 26, w: sq, h: sq, seats: 4 },
  { n: 4, zone: 'Sala principal', x: 528, y: 26, w: sq, h: sq, seats: 4 },
  { n: 5, zone: 'Sala principal', x: 704, y: 26, w: 196, h: sq, seats: 6 },
  { n: 6, zone: 'Sala principal', x: 40, y: 220, w: sq, h: sq, seats: 4 },
  { n: 7, zone: 'Sala principal', x: 216, y: 220, w: sq, h: sq, seats: 4 },
  { n: 8, zone: 'Sala principal', x: 392, y: 230, w: rd, h: rd, seats: 2, round: true },
  { n: 9, zone: 'Sala principal', x: 548, y: 220, w: 352, h: sq, seats: 10 },
  { n: 10, zone: 'Sala principal', x: 40, y: 414, w: rd, h: rd, seats: 2, round: true },
  { n: 11, zone: 'Sala principal', x: 196, y: 404, w: sq, h: sq, seats: 4 },
  { n: 12, zone: 'Sala principal', x: 372, y: 404, w: sq, h: sq, seats: 4 },
  { n: 13, zone: 'Sala principal', x: 548, y: 404, w: 196, h: sq, seats: 6 },
  { n: 14, zone: 'Esplanada', x: 40, y: 40, w: rd, h: rd, seats: 2, round: true },
  { n: 15, zone: 'Esplanada', x: 200, y: 40, w: rd, h: rd, seats: 2, round: true },
  { n: 16, zone: 'Esplanada', x: 360, y: 30, w: sq, h: sq, seats: 4 },
  { n: 17, zone: 'Esplanada', x: 540, y: 30, w: sq, h: sq, seats: 4 },
];

const TENANTS: SeedTenant[] = [
  {
    slug: 'demo', name: 'Sabores da Banda', brand: 'brasa', tables: DEMO_TABLES,
    staff: [{ name: 'Ana M.', role: 'CASHIER' }, { name: 'João', role: 'WAITER' }, { name: 'Gerente', role: 'MANAGER' }],
    menu: {
      Pratos: [
        // Modelo de EXEMPLO (não é um prato): só para testar o AR até haver modelos reais.
        { name: 'Muamba de Galinha', description: 'Galinha em molho de dendém com quiabos, servida com funge.', price: 850000, modelGlbUrl: 'https://modelviewer.dev/shared-assets/models/Astronaut.glb', prepMinutes: 20,
          optionGroups: [
            { name: 'Acompanhamento', required: true, max: 1, options: [{ label: 'Funge de bombó', price: 0 }, { label: 'Funge de milho', price: 0 }, { label: 'Arroz branco', price: 0 }] },
            { name: 'Extras', required: false, max: 3, options: [{ label: 'Ovo cozido', price: 50000 }, { label: 'Dose extra de quiabos', price: 80000 }, { label: 'Picante à parte', price: 0 }] },
          ] },
        { name: 'Calulu de Peixe', description: 'Peixe seco e fresco com legumes e óleo de palma.', price: 920000, allergens: ['peixe'] },
        { name: 'Mufete', description: 'Peixe grelhado, feijão de óleo de palma, banana e mandioca.', price: 1150000, allergens: ['peixe'] },
        { name: 'Feijão de Óleo de Palma', price: 680000 },
        { name: 'Cabidela', price: 890000 },
        { name: 'Moamba de Ginguba', price: 820000, allergens: ['amendoim'] },
        { name: 'Kizaca com Peixe', price: 760000, allergens: ['peixe'] },
        { name: 'Caldeirada de Cabrito', price: 980000 },
      ],
      Grelhados: [
        { name: 'Frango Grelhado', price: 750000 }, { name: 'Espetada Mista', price: 1050000 },
        { name: 'Peixe do Dia', price: 1200000, allergens: ['peixe'] }, { name: 'Entrecosto', price: 950000 },
      ],
      Petiscos: [
        { name: 'Jinguba Torrada', price: 150000, allergens: ['amendoim'] }, { name: 'Pastéis de Bacalhau', price: 350000, allergens: ['peixe', 'glúten'] },
        { name: 'Bolinhos de Mandioca', price: 280000 }, { name: 'Asas Picantes', price: 420000 },
      ],
      Bebidas: [
        { name: 'Cuca 33 cl', price: 80000 }, { name: 'Sumo de Múcua', price: 150000, allergens: ['leite'] }, { name: 'Sumo de Maracujá', price: 150000 },
        { name: 'Água 50 cl', price: 50000 }, { name: 'Café', price: 60000 }, { name: 'Vinho tinto (copo)', price: 250000 },
      ],
      Sobremesas: [
        { name: 'Doce de Ginguba', description: 'Doce tradicional de amendoim.', price: 300000, allergens: ['amendoim'] },
        { name: 'Mousse de Maracujá', price: 320000, allergens: ['leite', 'ovo'] }, { name: 'Cocada Amarela', price: 280000, allergens: ['ovo'] },
        { name: 'Pudim', price: 260000, allergens: ['leite', 'ovo'], available: false },
      ],
    },
  },
  {
    slug: 'marisqueira', name: 'Marisqueira da Ilha', brand: 'noir',
    tables: [
      { n: 1, zone: 'Sala', x: 40, y: 40, w: sq, h: sq, seats: 4 },
      { n: 2, zone: 'Sala', x: 220, y: 40, w: sq, h: sq, seats: 4 },
      { n: 3, zone: 'Sala', x: 400, y: 40, w: 196, h: sq, seats: 6 },
    ],
    staff: [{ name: 'Carla', role: 'CASHIER' }],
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
  const brandIds: Record<string, string> = {};
  for (const [slug, b] of Object.entries(BRANDS)) {
    const row = await prisma.brand.upsert({ where: { slug }, update: { name: b.name, tokens: b.tokens }, create: { slug, name: b.name, tokens: b.tokens } });
    brandIds[slug] = row.id;
  }
  // Contas de TESTE do portal: uma da plataforma e um revendedor da marca Brasa (palavras-passe reaproveitadas entre seeds)
  const accountsFile = '.portal-accounts.local.json';
  const accounts: Record<string, { name: string; role: string; brand: string | null; password: string }> = existsSync(accountsFile) ? JSON.parse(readFileSync(accountsFile, 'utf8')) : {};
  for (const a of [
    { email: 'plataforma@mesaviva.local', name: 'Equipa MesaViva', role: 'ADMIN' as const, brand: null },
    { email: 'revenda.brasa@mesaviva.local', name: 'Revendedor Brasa', role: 'RESELLER' as const, brand: 'brasa' },
  ]) {
    const password = accounts[a.email]?.password ?? tempPassword();
    const data = { name: a.name, role: a.role, brandId: a.brand ? brandIds[a.brand] : null, passwordHash: await hashPin(password), active: true };
    await prisma.platformUser.upsert({ where: { email: a.email }, update: data, create: { email: a.email, ...data } });
    accounts[a.email] = { name: a.name, role: a.role, brand: a.brand, password };
  }
  writeFileSync(accountsFile, JSON.stringify(accounts, null, 2));

  // Administrador geral (entra no portal e em todos os restaurantes), se estiver definido no .env
  const adminEmail = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  if (adminEmail && process.env.SUPERADMIN_PASSWORD) {
    const data = { name: process.env.SUPERADMIN_NAME?.trim() || 'Administrador MesaViva', role: 'ADMIN' as const, brandId: null, passwordHash: await hashPin(process.env.SUPERADMIN_PASSWORD), active: true };
    await prisma.platformUser.upsert({ where: { email: adminEmail }, update: data, create: { email: adminEmail, ...data } });
  }

  if (process.argv.includes('--brands-only')) {
    console.log('Marcas e contas de teste do portal actualizadas (restaurantes e equipa ficaram como estavam).');
    return;
  }

  const kitchenCodes: Record<string, string> = {};
  const previousCodes: Record<string, string> = existsSync('.kitchen-codes.local.json') ? JSON.parse(readFileSync('.kitchen-codes.local.json', 'utf8')) : {};
  // Entradas de teste da equipa: e-mail -> palavra-passe (reaproveitadas entre seeds)
  const loginsFile = '.staff-logins.local.json';
  const previousLogins: Record<string, Record<string, string>> = existsSync(loginsFile) ? JSON.parse(readFileSync(loginsFile, 'utf8')) : {};
  const logins: Record<string, Record<string, string>> = {};
  // Tokens dos QR: aleatórios (impossíveis de adivinhar) e reaproveitados entre seeds, para os QR impressos continuarem válidos.
  const qrLinks: Record<string, Record<string, string>> = {};
  const previousQr: Record<string, Record<string, string>> = existsSync('.qr-links.local.json') ? JSON.parse(readFileSync('.qr-links.local.json', 'utf8')) : {};
  const menuUrl = process.env.MENU_DEV_URL ?? 'http://localhost:3000';

  for (const t of TENANTS) {
    const code = previousCodes[t.slug] ?? kitchenCode();
    kitchenCodes[t.slug] = code;
    const data = { name: t.name, brandId: brandIds[t.brand], kitchenTokenHash: sha256(code.toUpperCase()) };
    const tenant = await prisma.tenant.upsert({ where: { slug: t.slug }, update: data, create: { slug: t.slug, ...data } });

    // E-mails de teste: nome.função@restaurante.mesaviva.test
    const staff = await Promise.all(
      t.staff.map(async (s) => {
        const local = s.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
        const email = `${local}.${s.role.toLowerCase()}@${t.slug}.mesaviva.test`;
        const password = previousLogins[t.slug]?.[email] ?? tempPassword();
        return { ...s, email, password, passwordHash: await hashPin(password) };
      }),
    );
    logins[t.slug] = Object.fromEntries(staff.map((s) => [s.email, s.password]));

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;
      // Reset dos dados de demonstração do tenant
      await tx.payment.deleteMany({});
      await tx.order.deleteMany({});
      await tx.tab.deleteMany({});
      await tx.category.deleteMany({});
      await tx.diningTable.deleteMany({});
      await tx.staffUser.deleteMany({});

      await tx.staffUser.createMany({ data: staff.map((s) => ({ tenantId: tenant.id, name: s.name, email: s.email, role: s.role, passwordHash: s.passwordHash })) });

      const tokens = t.tables.map((m) => {
        const kept = previousQr[t.slug]?.[`Mesa ${m.n}`]?.match(/\/t\/([0-9a-f]{32})\?/)?.[1];
        return kept ?? randomBytes(16).toString('hex');
      });
      qrLinks[t.slug] = Object.fromEntries(t.tables.map((m, i) => [`Mesa ${m.n}`, `${menuUrl}/t/${tokens[i]}?r=${t.slug}`]));
      await tx.diningTable.createMany({
        data: t.tables.map((m, i) => ({
          tenantId: tenant.id, number: m.n, label: `Mesa ${m.n}`, token: tokens[i], zone: m.zone, seats: m.seats,
          shape: m.round ? 'ROUND' : 'RECT', posX: m.x, posY: m.y, width: m.w, height: m.h,
        })),
      });

      let cPos = 0;
      for (const [categoryName, dishes] of Object.entries(t.menu)) {
        const category = await tx.category.create({ data: { tenantId: tenant.id, name: categoryName, position: cPos++ } });
        await tx.dish.createMany({
          data: dishes.map((d, i) => ({
            tenantId: tenant.id, categoryId: category.id, position: i, name: d.name, description: d.description ?? '', price: d.price,
            allergens: d.allergens ?? [], available: d.available ?? true, modelGlbUrl: d.modelGlbUrl,
            code: `${categoryName.slice(0, 2).toUpperCase()}-${String(i + 1).padStart(3, '0')}`, prepMinutes: d.prepMinutes, optionGroups: d.optionGroups ?? [],
          })),
        });
      }
    });
    console.log(`Seed: ${t.name} (${t.slug}) · marca ${BRANDS[t.brand].name}`);
  }

  // Credenciais de TESTE (ficheiros no .gitignore)
  writeFileSync('.kitchen-codes.local.json', JSON.stringify(kitchenCodes, null, 2));
  writeFileSync(loginsFile, JSON.stringify(logins, null, 2));
  writeFileSync('.qr-links.local.json', JSON.stringify(qrLinks, null, 2));
  console.log('Códigos da cozinha: .kitchen-codes.local.json · Entradas da equipa: .staff-logins.local.json · Links dos QR: .qr-links.local.json · Contas do portal: '+'.portal-accounts.local.json');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
