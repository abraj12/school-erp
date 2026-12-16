// Boots the real stack for end-to-end tests: PostgreSQL, Valkey, S3, the built API and the built web app.
// Everything is disposable. Port 3199 answers once the stack is ready and serves the bootstrap invite link.
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer } from 'testcontainers';

const api = path.resolve(import.meta.dirname, '../../api');
const web = path.resolve(import.meta.dirname, '..');
const origin = 'http://localhost:3100';

const [db, valkey] = await Promise.all([
  new PostgreSqlContainer('postgres:18-alpine').start(),
  new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
]);
const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: '4100',
  LOGIN_IP_LIMIT: '1000',
  DATABASE_URL: db.getConnectionUri(),
  REDIS_URL: `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
  APP_ORIGIN: origin,
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
};
const sh = (cmd, cwd) => execSync(cmd, { cwd, env, encoding: 'utf8' });
sh('pnpm exec prisma migrate deploy', api);
sh('node dist/seed-roles.js', api);
const invite = sh('node dist/bootstrap-admin.js admin@school.test Asha', api).trim().split('\n').at(-1);

const children = [
  spawn(process.execPath, ['dist/main.js'], { cwd: api, env, stdio: ['ignore', 'pipe', 'inherit'] }),
  spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', '3100'], {
    cwd: web,
    env: { ...env, NODE_ENV: 'production' },
    stdio: ['ignore', 'ignore', 'inherit'],
  }),
];
// Outside production the API prints messages instead of sending them; keep the latest invite link.
let lastInvite = '';
let tail = '';
children[0].stdout.on('data', (chunk) => {
  tail = (tail + chunk).slice(-20_000);
  lastInvite = [...tail.matchAll(/https?:\/\/[^\s"]*accept-invite#token=[\w-]+/g)].at(-1)?.[0] ?? lastInvite;
});
const stop = () => {
  for (const c of children) c.kill();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} never became ready`);
}
await waitFor('http://localhost:4100/health/ready');
await waitFor(`${origin}/login`);
createServer((req, res) => res.end(req.url === '/last-invite' ? lastInvite : invite)).listen(3199);
