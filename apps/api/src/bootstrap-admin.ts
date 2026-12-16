// Usage: pnpm --filter @erp/api bootstrap-admin <email> <first name>
import { loadConfig } from './common/config.js';
import { createDb } from './common/db.js';
import { bootstrapAdmin } from './modules/iam/application/bootstrap.js';

const [email, firstName] = process.argv.slice(2);
if (!email || !firstName) {
  console.error('Usage: bootstrap-admin <email> <first name>');
  process.exit(2);
}
const config = loadConfig();
const db = createDb(config.DATABASE_URL, 2);
try {
  console.log(await bootstrapAdmin(db, { email, firstName, origin: config.APP_ORIGIN }));
} finally {
  await db.$disconnect();
}
