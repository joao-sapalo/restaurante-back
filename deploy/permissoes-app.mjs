#!/usr/bin/env node
/**
 * Dá ao papel da API as permissões que as migrações dão a "mesaviva_app".
 *
 * As migrações só fazem os GRANT se existir um papel com esse nome exacto. No cPanel os papéis
 * levam o prefixo da conta (ex.: africabuildstech_rest_app), por isso, depois de cada `pnpm db:deploy`:
 *
 *   node deploy/permissoes-app.mjs africabuildstech_rest_app | psql "$DATABASE_URL" -v ON_ERROR_STOP=1
 *
 * Lê os GRANT de todas as migrações (as novas entram sozinhas) e troca o nome do papel.
 * Pode repetir-se sem problema.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const role = process.argv[2];
if (!role || !/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
  console.error('Uso: node deploy/permissoes-app.mjs <papel_da_api>');
  process.exit(1);
}
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');
const grants = [];
for (const m of readdirSync(dir).sort()) {
  let sql;
  try { sql = readFileSync(join(dir, m, 'migration.sql'), 'utf8'); } catch { continue; }
  for (const g of sql.match(/GRANT[^;]*\bTO\s+mesaviva_app\s*;/gi) ?? []) grants.push(`-- ${m}\n${g.replace(/\bmesaviva_app\b/g, role).replace(/\s+/g, ' ')}`);
}
if (!grants.length) { console.error('Nenhum GRANT encontrado nas migrações.'); process.exit(1); }
console.log(`BEGIN;\n${grants.join('\n')}\nCOMMIT;`);
