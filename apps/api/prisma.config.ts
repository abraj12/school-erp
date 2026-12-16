import path from 'node:path';
import { defineConfig } from 'prisma/config';

const root = path.resolve(import.meta.dirname, '../../prisma');

export default defineConfig({
  schema: path.join(root, 'schema'),
  migrations: { path: path.join(root, 'migrations') },
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://unset@localhost/unset' },
});
