// Proves that a backup of this database can be restored.
//
//   node infra/backup/restore-drill.mjs
//
// Needs Docker. Uses two throwaway PostgreSQL containers and touches nothing else:
// migrations and data go into the first, it is dumped, the dump is restored into the second,
// and the two are compared table by table. Exits non-zero if anything differs.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const image = 'postgres:18-alpine';
const api = path.resolve(import.meta.dirname, '../../apps/api');
const suffix = process.pid;
const source = `erp-drill-source-${suffix}`;
const target = `erp-drill-target-${suffix}`;
const port = 55000 + (suffix % 5000);

const docker = (args, options = {}) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
const psql = (container, sql) => docker(['exec', container, 'psql', '-U', 'drill', '-d', 'erp', '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(name, extra = []) {
  docker(['run', '-d', '--name', name, '-e', 'POSTGRES_USER=drill', '-e', 'POSTGRES_PASSWORD=drill-only', '-e', 'POSTGRES_DB=erp', ...extra, image]);
  for (let i = 0; i < 60; i++) {
    try {
      // The image restarts once during initialisation; a query over TCP only succeeds after that.
      docker(['exec', name, 'psql', '-h', '127.0.0.1', '-U', 'drill', '-d', 'erp', '-c', 'select 1'], { stdio: 'ignore', env: process.env });
      return;
    } catch {
      await sleep(1000);
    }
  }
  throw new Error(`${name} did not start`);
}

function fingerprint(container) {
  const tables = psql(container, `select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`).split('\n');
  const out = {};
  for (const t of tables) out[t] = psql(container, `select count(*) || ':' || coalesce(md5(string_agg(md5(x::text), '' order by md5(x::text))), '-') from "${t}" x`);
  return out;
}

const began = Date.now();
let failed = false;
try {
  console.log('1. Starting a source database and applying every migration');
  await start(source, ['-p', `127.0.0.1:${port}:5432`]);
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: `postgresql://drill:drill-only@127.0.0.1:${port}/erp`,
    // Required by the config loader; the seed script connects to neither.
    REDIS_URL: 'redis://127.0.0.1:1',
    APP_ORIGIN: 'http://localhost:3000',
    FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  };
  const prisma = path.join(api, 'node_modules/prisma/build/index.js');
  execFileSync(process.execPath, [prisma, 'migrate', 'deploy'], { cwd: api, env, stdio: 'ignore' });
  execFileSync(process.execPath, ['dist/seed-roles.js'], { cwd: api, env, stdio: ['ignore', 'ignore', 'inherit'] });
  psql(source, `insert into persons (first_name, last_name) select 'Drill', 'Person ' || g from generate_series(1, 5000) g`);
  const before = fingerprint(source);
  console.log(`   ${Object.keys(before).length} tables`);

  console.log('2. Taking a backup');
  docker(['exec', source, 'pg_dump', '-U', 'drill', '-d', 'erp', '-Fc', '-f', '/tmp/backup.dump']);
  const dump = execFileSync('docker', ['exec', source, 'cat', '/tmp/backup.dump'], { maxBuffer: 512 * 1024 * 1024 });
  // Roles belong to the server, not to a database, so pg_dump leaves them out. Without them the restore fails.
  const roles = docker(['exec', source, 'pg_dumpall', '-U', 'drill', '--roles-only', '--no-role-passwords']);
  console.log(`   database ${(dump.length / 1024).toFixed(0)} KB, plus roles`);

  console.log('3. Restoring it into a second, empty database');
  await start(target);
  // "role drill already exists" is expected here; everything else in the file is new.
  execFileSync('docker', ['exec', '-i', target, 'psql', '-U', 'drill', '-d', 'erp'], { input: roles, stdio: ['pipe', 'ignore', 'ignore'] });
  execFileSync('docker', ['exec', '-i', target, 'sh', '-c', 'cat > /tmp/backup.dump'], { input: dump });
  docker(['exec', target, 'pg_restore', '-U', 'drill', '-d', 'erp', '--no-owner', '--exit-on-error', '/tmp/backup.dump']);

  console.log('4. Comparing every table, row for row');
  const after = fingerprint(target);
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const different = names.filter((t) => before[t] !== after[t]);
  if (different.length) {
    failed = true;
    for (const t of different) console.error(`   DIFFERS: ${t}  source=${before[t]}  restored=${after[t]}`);
  } else {
    console.log(`   all ${names.length} tables identical`);
  }
  console.log(`${failed ? 'FAILED' : 'PASSED'} in ${Math.round((Date.now() - began) / 1000)} s`);
} catch (e) {
  failed = true;
  console.error('FAILED:', e instanceof Error ? e.message : e);
} finally {
  for (const name of [source, target]) {
    try {
      docker(['rm', '-f', '-v', name], { stdio: 'ignore' });
    } catch {
      // it was never started
    }
  }
}
process.exit(failed ? 1 : 0);
