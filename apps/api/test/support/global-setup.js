import { execSync } from 'node:child_process';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer } from 'testcontainers';
import pg from 'pg';
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
import { Wait } from 'testcontainers';

export default async () => {
  process.env.TZ = 'Asia/Kolkata';
  const [db, valkey, s3] = await Promise.all([
    new PostgreSqlContainer('postgres:18-alpine').withDatabase('erp_test').start(),
    new GenericContainer('valkey/valkey:8-alpine').withExposedPorts(6379).start(),
    new GenericContainer('chrislusf/seaweedfs:latest')
      .withCopyFilesToContainer([{ source: '../../infra/local/s3.json', target: '/etc/seaweedfs/s3.json' }])
      .withCommand(['server', '-dir=/data', '-s3', '-s3.port=8333', '-s3.config=/etc/seaweedfs/s3.json'])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forListeningPorts())
      .withStartupTimeout(180_000)
      .start(),
  ]);
  process.env.S3_ENDPOINT = `http://${s3.getHost()}:${s3.getMappedPort(8333)}`;
  process.env.S3_ACCESS_KEY = 'local-access-key';
  process.env.S3_SECRET_KEY = 'local-secret-key';
  const client = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: 'ap-south-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'local-access-key', secretAccessKey: 'local-secret-key' },
  });
  for (const Bucket of ['erp-files', 'erp-quarantine']) {
    for (let attempt = 1; ; attempt++) {
      try {
        await client.send(new CreateBucketCommand({ Bucket }));
        break;
      } catch (e) {
        if (attempt > 30) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  const owner = db.getConnectionUri();
  execSync('pnpm exec prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: owner },
  });
  const c = new pg.Client({ connectionString: owner });
  await c.connect();
  await c.query("CREATE ROLE erp_test_app LOGIN PASSWORD 'test-only' IN ROLE erp_app");
  await c.end();
  const app = new URL(owner);
  app.username = 'erp_test_app';
  app.password = 'test-only';
  process.env.TEST_OWNER_DATABASE_URL = owner;
  process.env.DATABASE_URL = app.toString();
  process.env.REDIS_URL = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
  globalThis.__ERP_CONTAINERS__ = [db, valkey, s3];
};
