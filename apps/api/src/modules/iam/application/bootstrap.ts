import type { Db } from '../../../common/db.js';
import { randomToken, sha256 } from '../../../common/crypto.js';
import { audit } from '../../audit/index.js';
import { syncSystemRoles } from './roles.seed.js';

/** Creates the first School Administrator and returns their invite link. Refuses if one exists. */
export async function bootstrapAdmin(db: Db, o: { email: string; firstName: string; origin: string }): Promise<string> {
  await syncSystemRoles(db);
  const token = randomToken();
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('last_admin'))`;
    if (await tx.userRole.count({ where: { role: { key: 'SCHOOL_ADMIN' }, status: 'ACTIVE' } })) {
      throw new Error('A School Administrator already exists. Invite further administrators from the application.');
    }
    const person = await tx.person.create({ data: { firstName: o.firstName, email: o.email } });
    const user = await tx.user.create({ data: { personId: person.id, loginIdentifier: o.email } });
    const role = await tx.role.findUniqueOrThrow({ where: { key: 'SCHOOL_ADMIN' } });
    await tx.userRole.create({ data: { userId: user.id, roleId: role.id, validFrom: new Date('2000-01-01') } });
    await tx.authToken.create({
      data: { userId: user.id, purpose: 'INVITE', tokenHash: sha256(token), expiresAt: new Date(Date.now() + 7 * 86_400_000) },
    });
    await audit(tx, { userId: null, requestId: 'bootstrap', ip: null }, { action: 'user.bootstrap_admin', entityType: 'user', entityId: user.id });
  });
  return `${o.origin}/accept-invite#token=${token}`;
}
