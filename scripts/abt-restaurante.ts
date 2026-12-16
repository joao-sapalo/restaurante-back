/**
 * Prepara o ABT Restaurante na base local: marca com as cores e a letra da casa, restaurante com o logótipo
 * e a ementa com as fotos dos pratos. Pode correr-se várias vezes (o que já existe não se duplica).
 *
 *   pnpm dev            (noutra janela: a API tem de estar a correr)
 *   pnpm abt
 *
 * Usa o administrador geral do .env (SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD).
 * As credenciais do dono ficam em .abt-restaurante.local.json (fora do git) e nunca são escritas no terminal.
 *
 * Por indicar pelo restaurante: preços (os pratos entram sem preço e escondidos até o terem), e-mail do dono,
 * número real de mesas, morada e telefone. Nomes e descrições a confirmar.
 */
import { PrismaClient } from '@prisma/client';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const API = process.env.ABT_API_URL ?? process.env.PUBLIC_API_URL ?? 'http://localhost:3001';
const DIR = join(__dirname, 'abt-restaurante');
const CREDS = join(__dirname, '..', '.abt-restaurante.local.json');
const SLUG = 'abt-restaurante';

/** Marca ABT: laranja #F7801E, preto #171717, creme #FFF3DC e Montserrat (identidade do restaurante). */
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
    // Garfo e faca cruzados, como no selo
    glyph: 'M6 3v5a2 2 0 0 0 2 2v11M8 3v4M4 3v4M18 3c-2 1-3 4-3 7h3v11',
  },
};

/** Ementa do site do ABT Restaurante (src/menu-data.js do projecto do site). Sem preços. */
const MENU: Record<string, Array<{ img: string; name: string; description: string; allergens?: string[]; prepMinutes?: number }>> = {
  'Da terra': [
    { img: 'muamba-galinha', name: 'Muamba de galinha', description: 'Galinha estufada devagar no molho de óleo de palma, servida com funge, kizaca e jindungo fresco.' },
    { img: 'calulu-peixe', name: 'Calulu de peixe', description: 'Posta de peixe cozinhada com quiabo, tomate e folhas num caldo dourado de óleo de palma.', allergens: ['peixe'] },
    { img: 'calulu-funge', name: 'Calulu com funge', description: 'O calulu de sempre: peixe, folhas e quiabo num caldo quente, com funge ao lado.', allergens: ['peixe'] },
    { img: 'funge-carne', name: 'Funge com carne guisada', description: 'Carne guisada em molho espesso, feijão de óleo de palma e couve salteada, com funge.' },
    { img: 'feijao-kizaca', name: 'Feijão de óleo de palma com kizaca', description: 'Feijão de óleo de palma, kizaca com carne e funge, tudo no mesmo prato, como em casa.' },
    { img: 'kizaca-mandioca', name: 'Kizaca com dobrada', description: 'Folhas de mandioca pisadas, cozinhadas com dobrada e jindungo, com mandioca cozida.' },
  ],
  Grelhados: [
    { img: 'peixe-grelhado', name: 'Peixe grelhado à angolana', description: 'Peixe inteiro na grelha, com feijão de óleo de palma, banana-pão, batata-doce, mandioca e jindungo.', allergens: ['peixe'] },
  ],
  'Para todos': [
    { img: 'hamburguer', name: 'Hambúrguer da casa', description: 'Duplo de carne, queijo, bacon, alface e tomate, com batata frita e o molho da casa.', allergens: ['glúten', 'leite'] },
  ],
};

async function call<T>(path: string, init: RequestInit & { token?: string; tenant?: string } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('authorization', `Bearer ${init.token}`);
  if (init.tenant) headers.set('x-tenant', init.tenant);
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
  const res = await fetch(API + path, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : null) as T;
}

function upload(path: string, file: string, token: string, mime: string) {
  const form = new FormData();
  form.append('file', new Blob([readFileSync(file)], { type: mime }), file.split(/[\\/]/).pop());
  return call<{ url?: string; logoUrl?: string }>(path, { method: 'POST', body: form, token, tenant: SLUG });
}

(async () => {
  const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD;
  if (!email || !password) throw new Error('Defina SUPERADMIN_EMAIL e SUPERADMIN_PASSWORD no .env (pnpm superadmin).');

  // 1) Marca (não há rota para criar marcas: escreve-se directamente; a tabela das marcas não tem RLS)
  const prisma = new PrismaClient();
  const brand = await prisma.brand.upsert({
    where: { slug: BRAND.slug },
    update: { name: BRAND.name, tokens: BRAND.tokens },
    create: { slug: BRAND.slug, name: BRAND.name, tokens: BRAND.tokens },
  });
  await prisma.$disconnect();
  console.log(`Marca: ${brand.name}`);

  // 2) Restaurante, criado pelo portal como um revendedor faria
  const { token: portal } = await call<{ token: string }>('/platform/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  const list = await call<Array<{ id: string; slug: string }>>(`/platform/tenants?q=${SLUG}`, { token: portal });
  if (!list.some((t) => t.slug === SLUG)) {
    const created = await call<{ credentials: Record<string, string> }>('/platform/tenants', {
      method: 'POST', token: portal,
      body: JSON.stringify({
        brandId: brand.id, name: 'ABT Restaurante', slug: SLUG, plan: 'PROFISSIONAL',
        contactName: 'Gerência ABT Restaurante', contactEmail: 'gerencia@abt-restaurante.test', tables: 10, sampleMenu: false,
      }),
    });
    writeFileSync(CREDS, JSON.stringify({ restaurante: SLUG, ...created.credentials, nota: 'Contas de teste locais. Trocar o e-mail do dono pelo verdadeiro.' }, null, 2));
    console.log(`Restaurante criado. Credenciais do dono em ${CREDS}`);
  } else {
    console.log('Restaurante já existia.');
  }

  // 3) Entra como dono (administrador geral) para carregar o logótipo e a ementa
  const { adminToken } = await call<{ adminToken: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  const { token } = await call<{ token: string }>('/auth/admin/enter', { method: 'POST', token: adminToken, body: JSON.stringify({ restaurant: SLUG }) });

  await upload('/admin/settings/restaurant/logo', join(DIR, 'logo.png'), token, 'image/png');
  console.log('Logótipo carregado.');

  const products = await call<{ categories?: Array<{ id: string; name: string }>; products?: Array<{ name: string }> } | Array<{ name: string }>>('/admin/products', { token, tenant: SLUG });
  const existing = new Set((Array.isArray(products) ? products : products.products ?? []).map((p) => p.name));
  const cats = new Map((Array.isArray(products) ? [] : products.categories ?? []).map((c) => [c.name, c.id]));

  for (const [catName, dishes] of Object.entries(MENU)) {
    let catId = cats.get(catName);
    if (!catId) {
      const c = await call<{ id: string }>('/admin/categories', { method: 'POST', token, tenant: SLUG, body: JSON.stringify({ name: catName }) });
      catId = c.id;
      cats.set(catName, catId);
    }
    for (const d of dishes) {
      if (existing.has(d.name)) continue;
      // Sem preço ainda: fica fora do menu e da caixa até o restaurante o indicar em Produtos
      const p = await call<{ id: string }>('/admin/products', {
        method: 'POST', token, tenant: SLUG,
        body: JSON.stringify({
          name: d.name, description: d.description, categoryId: catId, price: 0, vatRate: 14,
          allergens: d.allergens ?? [], optionGroups: [], prepMinutes: d.prepMinutes ?? null,
          available: false, showInMenu: true, showInPos: true,
        }),
      });
      const img = join(DIR, `${d.img}.webp`);
      if (existsSync(img)) await upload(`/admin/products/${p.id}/media/photo`, img, token, 'image/webp');
      console.log(`Prato: ${d.name}`);
    }
  }
  console.log('Pronto. Falta o restaurante indicar os preços (Produtos), as mesas reais e os contactos.');
})().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
