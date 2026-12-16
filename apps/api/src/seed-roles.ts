// Brings system roles and the permission catalogue in line with the code. Safe to run on every deploy.
import { loadConfig } from './common/config.js';
import { createDb } from './common/db.js';
import { syncSystemRoles } from './modules/iam/application/roles.seed.js';

const db = createDb(loadConfig().DATABASE_URL, 2);
try {
  await syncSystemRoles(db);
  console.log('System roles and permissions are up to date.');
} finally {
  await db.$disconnect();
}
