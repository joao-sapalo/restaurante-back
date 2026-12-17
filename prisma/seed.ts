/**
 * Dados iniciais do ABT Restaurante: marca (cores e letra da casa), restaurante, logótipo, planta da sala,
 * equipa de teste e ementa com as fotos dos pratos (prisma/abt/).
 *
 * Pode correr-se várias vezes sem estragar nada: só cria o que falta. O que o restaurante já alterou
 * (preços, descrições, mesas, equipa) fica como está. Para recomeçar do zero: pnpm db:reset.
 * Corre como dono da base; como o RLS está em FORCE, cada escrita no restaurante define app.tenant_id.
 *
 * Produção: SEED_ACCOUNTS_FILE aponta para um JSON com as contas (ver deploy/README.md)
 * (endereço do menu, código da cozinha e contas reais da equipa). Com NODE_ENV=production este ficheiro
 * é obrigatório: as contas de TESTE nunca se criam em produção e não se escreve nenhum ficheiro .local.
 *
 * Por indicar pelo restaurante: preços (os pratos entram a 0 Kz e fora de venda), mesas reais,
 * morada, telefone e horário. Nomes e descrições dos pratos a rever por um falante angolano.
 */
import { PrismaClient, type StaffRole } from '@prisma/client';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashPin } from '../src/modules/identity/pin-hasher';
import { tempPassword } from '../src/modules/identity/secrets';

const prisma = new PrismaClient();
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const ASSETS = join(__dirname, 'abt');
const MEDIA_DIR = resolve(process.cwd(), 'uploads');
const PUBLIC_API = (process.env.PUBLIC_API_URL ?? `http://localhost:${process.env.PORT ?? 3001}`).replace(/\/$/, '');

/** Contas e endereço de produção (ver deploy/README.md). */
type ProdAccounts = {
  menuHost: string;
  kitchenCode: string;
  staff: Array<{ name: string; email: string; role: StaffRole; password: string }>;
};
const ACCOUNTS: ProdAccounts | null = process.env.SEED_ACCOUNTS_FILE
  ? (JSON.parse(readFileSync(process.env.SEED_ACCOUNTS_FILE, 'utf8')) as ProdAccounts)
  : null;
if (process.env.NODE_ENV === 'production' && !ACCOUNTS) {
  throw new Error('Em produção o seed precisa de SEED_ACCOUNTS_FILE (ver deploy/README.md): as contas de teste não se criam em produção.');
}

/** Código de emparelhamento legível (sem 0/O/1/I), ex.: 7KQM-X4TR-9WHC. */
function kitchenCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/** Copia uma imagem de prisma/abt/ para os ficheiros do restaurante e devolve o endereço público. */
function storeImage(tenantId: string, file: string): string | null {
  const src = join(ASSETS, file);
  if (!existsSync(src)) return null;
  const dir = join(MEDIA_DIR, tenantId);
  mkdirSync(dir, { recursive: true });
  const name = `${randomUUID()}.${file.split('.').pop()}`;
  writeFileSync(join(dir, name), readFileSync(src), { flag: 'wx' });
  return `${PUBLIC_API}/media/${tenantId}/${name}`;
}

// ---------- Marca ABT Restaurante ----------
const BRAND = {
  slug: 'abt',
  name: 'ABT Restaurante',
  tokens: {
    font: 'Montserrat, system-ui, sans-serif',
    fontUrl: 'https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700;800&display=swap',
    primary: '#F7801E', primaryText: '#A8520B', onPrimary: '#171717',
    bg: '#FFF8EE', surface: '#FFFFFF', floor: '#FBEEDB',
    text: '#171717', muted: '#5E554C', line: '#EADBC4', soft: '#FFE7CC',
    rail: '#171717', railText: '#FFF3DC', radius: '12px', dark: false,
    chart1: '#F7801E', chart2: '#2F6DB5',
    // Garfo e faca, como no selo
    glyph: 'M6 3v5a2 2 0 0 0 2 2v11M8 3v4M4 3v4M18 3c-2 1-3 4-3 7h3v11',
  },
};

// ---------- Restaurante ----------
const SLUG = 'abt-restaurante';
const NAME = 'ABT Restaurante';

type SeedDish = { img: string; name: string; description: string; allergens?: string[] };
/** Ementa do site e do convite do ABT Restaurante. Sem preços: o restaurante indica-os em Produtos. */
const MENU: Record<string, SeedDish[]> = {
  'Da terra': [
    { img: 'muamba-galinha', name: 'Muamba de galinha', description: 'Galinha estufada devagar no molho de óleo de palma, servida com funge, kizaca e jindungo fresco.' },
    { img: 'calulu-peixe', name: 'Calulu de peixe', description: 'Posta de peixe cozinhada com quiabo, tomate e folhas num caldo dourado de óleo de palma.', allergens: ['peixe'] },
    { img: 'calulu-funge', name: 'Calulu com funge', description: 'O calulu de sempre: peixe, folhas e quiabo num caldo quente, com funge ao lado.', allergens: ['peixe'] },
    { img: 'funge-carne', name: 'Funge com carne guisada', description: 'Carne guisada em molho espesso, feijão de óleo de palma e couve salteada, com funge.' },
    { img: 'feijao-kizaca', name: 'Feijão de óleo de palma com kizaca', description: 'Feijão de óleo de palma, kizaca com carne e funge, tudo no mesmo prato, como em casa.' },
    { img: 'kizaca-mandioca', name: 'Kizaca com dobrada', description: 'Folhas de mandioca pisadas, cozinhadas com dobrada e jindungo, com mandioca cozida.' },
    { img: 'kizaca-funge', name: 'Kizaca com funge', description: 'Kizaca com carne, feijão de óleo de palma e funge, como em casa.' },
  ],
  Grelhados: [
    { img: 'peixe-grelhado', name: 'Peixe grelhado à angolana', description: 'Peixe inteiro na grelha, com feijão de óleo de palma, banana-pão, batata-doce, mandioca e jindungo.', allergens: ['peixe'] },
    { img: 'carne-salteada', name: 'Carne salteada', description: 'Tiras de carne salteadas com pimento e cebola, arroz branco e batata frita.' },
  ],
  'Para todos': [
    { img: 'hamburguer', name: 'Hambúrguer da casa', description: 'Duplo de carne, queijo, bacon, alface e tomate, com batata frita e o molho da casa.', allergens: ['glúten', 'leite'] },
  ],
  'Mesa de Natal': [
    { img: 'bacalhau-consoada', name: 'Bacalhau da consoada', description: 'Lombos de bacalhau com azeite e alho, o prato da noite de 24 em muitas casas angolanas.', allergens: ['peixe'] },
    { img: 'peru-assado', name: 'Peru assado', description: 'Assado inteiro, dourado no forno, para partilhar ao centro da mesa.' },
    { img: 'bacalhau-natas', name: 'Bacalhau com natas', description: 'Bacalhau desfiado com batata e natas, gratinado no forno.', allergens: ['peixe', 'leite'] },
    { img: 'saltitao', name: 'Saltitão', description: 'A salada das festas, fresca e cremosa, que não falta na mesa.' },
    { img: 'bolo-rei', name: 'Bolo-rei', description: 'Com frutas cristalizadas e frutos secos, para acabar a consoada.', allergens: ['glúten', 'ovo', 'frutos de casca rija'] },
  ],
  'Mesa de Ano Novo': [
    { img: 'lombo-suino', name: 'Lombo de porco grelhado', description: 'Lombo grelhado e dourado, servido às fatias com batatas e alecrim.' },
    { img: 'lasanha-carne', name: 'Lasanha de carne', description: 'Camadas de massa, carne e molho, gratinadas no forno.', allergens: ['glúten', 'leite'] },
    { img: 'arroz-grega', name: 'Arroz à grega', description: 'Arroz colorido com legumes e passas, o acompanhamento da última noite do ano.' },
    { img: 'pave-chocolate', name: 'Pavê de chocolate', description: 'Sobremesa fresca de camadas, com chocolate e morangos, para depois da meia-noite.', allergens: ['glúten', 'leite', 'ovo'] },
  ],
};

/** Planta de TESTE (10 mesas de 4 lugares): o restaurante ajusta em Definições → Salão. */
const TABLES = Array.from({ length: 10 }, (_, i) => ({
  n: i + 1, zone: 'Sala principal', x: 40 + (i % 5) * 176, y: 36 + Math.floor(i / 5) * 190, w: 132, h: 132, seats: 4,
}));

/** Contas de TESTE da equipa (uma por função). */
const STAFF: Array<{ name: string; local: string; role: StaffRole }> = [
  { name: 'Gerente', local: 'gerente', role: 'MANAGER' },
  { name: 'Caixa', local: 'caixa', role: 'CASHIER' },
  { name: 'Garçon', local: 'empregado', role: 'WAITER' },
];

async function main() {
  const brand = await prisma.brand.upsert({
    where: { slug: BRAND.slug },
    update: { name: BRAND.name, tokens: BRAND.tokens },
    create: { slug: BRAND.slug, name: BRAND.name, tokens: BRAND.tokens },
  });

  // Administrador geral (entra no portal e no restaurante como dono), se estiver definido no .env
  const adminEmail = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  if (adminEmail && process.env.SUPERADMIN_PASSWORD) {
    const data = { name: process.env.SUPERADMIN_NAME?.trim() || 'Administrador', role: 'ADMIN' as const, brandId: null, passwordHash: await hashPin(process.env.SUPERADMIN_PASSWORD), active: true };
    await prisma.platformUser.upsert({ where: { email: adminEmail }, update: data, create: { email: adminEmail, ...data } });
  }

  if (process.argv.includes('--brands-only')) {
    console.log('Marca ABT actualizada (o restaurante ficou como estava).');
    return;
  }

  // Código da cozinha: reaproveitado entre seeds para os ecrãs emparelhados continuarem a funcionar
  const codesFile = '.kitchen-codes.local.json';
  const codes: Record<string, string> = !ACCOUNTS && existsSync(codesFile) ? JSON.parse(readFileSync(codesFile, 'utf8')) : {};
  codes[SLUG] = ACCOUNTS?.kitchenCode ?? codes[SLUG] ?? kitchenCode();
  // Em produção o menu tem endereço próprio (menu.dominio): é para lá que apontam os QR das mesas
  const domain = ACCOUNTS ? { domain: ACCOUNTS.menuHost.toLowerCase() } : {};
  const tenant = await prisma.tenant.upsert({
    where: { slug: SLUG },
    update: { name: NAME, brandId: brand.id, kitchenTokenHash: sha256(codes[SLUG].toUpperCase()), ...domain },
    create: { slug: SLUG, name: NAME, brandId: brand.id, plan: 'PROFISSIONAL', kitchenTokenHash: sha256(codes[SLUG].toUpperCase()), ...domain },
  });
  if (!ACCOUNTS) writeFileSync(codesFile, JSON.stringify({ [SLUG]: codes[SLUG] }, null, 2));

  if (!tenant.logoUrl) {
    const logoUrl = storeImage(tenant.id, 'logo.png');
    if (logoUrl) await prisma.tenant.update({ where: { id: tenant.id }, data: { logoUrl } });
  }

  // Equipa de teste: e-mails função@abt-restaurante.test, palavras-passe reaproveitadas entre seeds
  const loginsFile = '.staff-logins.local.json';
  const previous: Record<string, Record<string, string>> = existsSync(loginsFile) ? JSON.parse(readFileSync(loginsFile, 'utf8')) : {};
  const logins: Record<string, string> = {};
  const people = ACCOUNTS
    ? ACCOUNTS.staff
    : STAFF.map((s) => {
      const email = `${s.local}@${SLUG}.test`;
      return { name: s.name, role: s.role, email, password: previous[SLUG]?.[email] ?? tempPassword() };
    });
  const staff = await Promise.all(people.map(async ({ password, ...s }) => {
    logins[s.email] = password;
    return { ...s, email: s.email.toLowerCase(), passwordHash: await hashPin(password) };
  }));

  const qrFile = '.qr-links.local.json';
  const previousQr: Record<string, Record<string, string>> = existsSync(qrFile) ? JSON.parse(readFileSync(qrFile, 'utf8')) : {};
  const menuUrl = process.env.MENU_DEV_URL ?? 'http://localhost:3000';
  const created = { dishes: 0, photos: 0, tables: 0, staff: 0 };

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenant.id}, true)`;

    for (const s of staff) {
      if (await tx.staffUser.findFirst({ where: { email: s.email } })) continue;
      await tx.staffUser.create({ data: { tenantId: tenant.id, name: s.name, email: s.email, role: s.role, passwordHash: s.passwordHash } });
      created.staff++;
    }

    if ((await tx.diningTable.count()) === 0) {
      await tx.diningTable.createMany({
        data: TABLES.map((m) => {
          const kept = previousQr[SLUG]?.[`Mesa ${m.n}`]?.match(/\/t\/([0-9a-f]{32})\?/)?.[1];
          return {
            tenantId: tenant.id, number: m.n, label: `Mesa ${m.n}`, token: kept ?? randomBytes(16).toString('hex'), zone: m.zone, seats: m.seats,
            shape: 'RECT' as const, posX: m.x, posY: m.y, width: m.w, height: m.h,
          };
        }),
      });
      created.tables = TABLES.length;
    }
    const tables = await tx.diningTable.findMany({ orderBy: { number: 'asc' } });
    if (!ACCOUNTS) writeFileSync(qrFile, JSON.stringify({ [SLUG]: Object.fromEntries(tables.map((t) => [t.label, `${menuUrl}/t/${t.token}?r=${SLUG}`])) }, null, 2));

    // Ementa: categorias e pratos que faltam; os que já existem não se tocam (só ganham foto se não tiverem)
    let cPos = await tx.category.count();
    for (const [categoryName, dishes] of Object.entries(MENU)) {
      const category = (await tx.category.findFirst({ where: { name: { equals: categoryName, mode: 'insensitive' } } }))
        ?? (await tx.category.create({ data: { tenantId: tenant.id, name: categoryName, position: cPos++ } }));
      let dPos = await tx.dish.count({ where: { categoryId: category.id } });
      for (const d of dishes) {
        const found = await tx.dish.findFirst({ where: { name: { equals: d.name, mode: 'insensitive' } } });
        if (found) {
          if (!found.imageUrl) {
            await tx.dish.update({ where: { id: found.id }, data: { imageUrl: storeImage(tenant.id, `${d.img}.webp`) } });
            created.photos++;
          }
          continue;
        }
        await tx.dish.create({
          data: {
            tenantId: tenant.id, categoryId: category.id, position: dPos++, name: d.name, description: d.description,
            price: 0, available: false, allergens: d.allergens ?? [], imageUrl: storeImage(tenant.id, `${d.img}.webp`),
          },
        });
        created.dishes++;
        created.photos++;
      }
    }
  }, { timeout: 60_000 });

  console.log(`Seed: ${NAME} · ${created.dishes} pratos novos, ${created.photos} fotos, ${created.tables} mesas, ${created.staff} contas da equipa.`);
  if (ACCOUNTS) {
    console.log(`Produção: menu em https://${ACCOUNTS.menuHost}. Contas e código da cozinha: as do ficheiro SEED_ACCOUNTS_FILE.`);
  } else {
    writeFileSync(loginsFile, JSON.stringify({ [SLUG]: logins }, null, 2));
    console.log('Código da cozinha: .kitchen-codes.local.json · Entradas da equipa: .staff-logins.local.json · Links dos QR: .qr-links.local.json');
  }
  console.log('Falta: preços (Produtos), mesas reais (Definições → Salão), morada, telefone e horário (Definições → Restaurante).');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
