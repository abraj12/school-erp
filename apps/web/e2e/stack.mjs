// Boots the real stack for end-to-end tests: PostgreSQL, Valkey, S3, the built API and the built web app.
// Everything is disposable. Port 3199 answers once the stack is ready and serves the bootstrap invite link.
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';

const api = path.resolve(import.meta.dirname, '../../api');
const web = path.resolve(import.meta.dirname, '..');
const origin = 'http://localhost:3100';

const [db, valkey, s3] = await Promise.all([
  new PostgreSqlContainer('postgres:18-alpine').start(),
  new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
  new GenericContainer('chrislusf/seaweedfs:latest')
    .withCopyFilesToContainer([{ source: path.resolve(web, '../../infra/local/s3.json'), target: '/etc/seaweedfs/s3.json' }])
    .withCommand(['server', '-dir=/data', '-s3', '-s3.port=8333', '-s3.config=/etc/seaweedfs/s3.json'])
    .withExposedPorts(8333)
    .withWaitStrategy(Wait.forListeningPorts())
    .withStartupTimeout(180_000)
    .start(),
]);

// A stand-in for ClamAV that speaks its INSTREAM protocol and flags only the standard EICAR test string.
const clamd = createTcpServer((socket) => {
  let received = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    received = Buffer.concat([received, chunk]);
    let at = received.indexOf(0) + 1;
    if (at === 0) return;
    const parts = [];
    while (received.length >= at + 4) {
      const size = received.readUInt32BE(at);
      at += 4;
      if (size === 0) {
        const infected = Buffer.concat(parts).includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE');
        return socket.end(infected ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
      }
      if (received.length < at + size) return;
      parts.push(received.subarray(at, at + size));
      at += size;
    }
  });
}).listen(3198, '127.0.0.1');
const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: '4100',
  LOGIN_IP_LIMIT: '1000',
  DATABASE_URL: db.getConnectionUri(),
  REDIS_URL: `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`,
  APP_ORIGIN: origin,
  FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
  S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
  S3_ACCESS_KEY: 'local-access-key',
  S3_SECRET_KEY: 'local-secret-key',
  CLAMAV_HOST: '127.0.0.1',
  CLAMAV_PORT: '3198',
};
const sh = (cmd, cwd) => execSync(cmd, { cwd, env, encoding: 'utf8' });
const createBuckets = `
  const { S3Client, CreateBucketCommand } = require('@aws-sdk/client-s3');
  const c = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: 'ap-south-1', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY } });
  (async () => {
    for (const Bucket of ['erp-files', 'erp-quarantine']) {
      for (let attempt = 1; ; attempt++) {
        try { await c.send(new CreateBucketCommand({ Bucket })); break; }
        catch (e) { if (attempt > 30) throw e; await new Promise((r) => setTimeout(r, 1000)); }
      }
    }
  })().catch((e) => { console.error(e); process.exit(1); });
`;
execSync(`"${process.execPath}" -`, { cwd: api, env, input: createBuckets });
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
let lastCode = '';
let lastContactCode = '';
let tail = '';
children[0].stdout.on('data', (chunk) => {
  tail = (tail + chunk).slice(-20_000);
  lastCode = [...tail.matchAll(/\[not sent\] SMS to \S+: (\d{6}) is your school sign-in code/g)].at(-1)?.[1] ?? lastCode;
  lastContactCode = [...tail.matchAll(/\[not sent\] \w+ to \S+: (\d{6}) is your code to confirm/g)].at(-1)?.[1] ?? lastContactCode;
  lastInvite = [...tail.matchAll(/https?:\/\/[^\s"]*accept-invite#token=[\w-]+/g)].at(-1)?.[0] ?? lastInvite;
});
const stop = () => {
  for (const c of children) c.kill();
  clamd.close();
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
createServer((req, res) => res.end(req.url === '/last-invite' ? lastInvite : req.url === '/last-code' ? lastCode : req.url === '/last-contact-code' ? lastContactCode : invite)).listen(3199);
