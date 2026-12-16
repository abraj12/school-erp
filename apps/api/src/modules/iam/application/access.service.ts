import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock.js';
import type { Db } from '../../../common/db.js';
import { DB } from '../../../common/tokens.js';

export interface Access {
  roles: string[];
  mfaRequiredByRole: boolean;
  /** permission key -> scopes granted */
  permissions: Map<string, Set<string>>;
}

export function today(clock: Clock): Date {
  const ist = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(clock.now());
  return new Date(`${ist}T00:00:00Z`);
}

@Injectable()
export class AccessService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Read from the database on every call, so a revoked role stops working on the next request. */
  async forUser(userId: string): Promise<Access> {
    const day = today(this.clock);
    const grants = await this.db.userRole.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        validFrom: { lte: day },
        OR: [{ validUntil: null }, { validUntil: { gte: day } }],
      },
      select: {
        role: {
          select: { key: true, mfaRequired: true, permissions: { select: { scope: true, permission: { select: { key: true } } } } },
        },
      },
    });
    const access: Access = { roles: [], mfaRequiredByRole: false, permissions: new Map() };
    for (const { role } of grants) {
      if (!access.roles.includes(role.key)) access.roles.push(role.key);
      access.mfaRequiredByRole ||= role.mfaRequired;
      for (const p of role.permissions) {
        const scopes = access.permissions.get(p.permission.key) ?? new Set<string>();
        access.permissions.set(p.permission.key, scopes.add(p.scope));
      }
    }
    access.roles.sort();
    return access;
  }
}
