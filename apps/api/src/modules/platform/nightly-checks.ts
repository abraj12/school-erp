import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { DB } from '../../common/tokens.js';
import { istDate } from '../calendar/working-days.js';
import { FilesService } from '../files/application/files.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { peopleWith } from '../operations/shared.js';

/** Things the school should not have to remember to do: proving the audit log is whole, and clearing out forgotten uploads. */
@Injectable()
export class NightlyChecks {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
    private readonly files: FilesService,
  ) {}

  /** Returns the number of the first record that no longer matches the chain, or null. A break is reported once, to those who may read the log. */
  async auditChain(): Promise<string | null> {
    const [row] = await this.db.$queryRaw<{ seq: bigint | null }[]>`SELECT audit_chain_first_break() AS seq`;
    if (row?.seq == null) return null;
    const seq = row.seq.toString();
    for (const personId of await peopleWith(this.db, new Date(istDate(this.clock.now())), ['audit.read'])) {
      await this.notifications.notify({
        eventKey: 'audit.chain_broken', personId, dedupeKey: `audit.chain_broken:${seq}:${personId}`, channels: ['EMAIL'],
        title: 'The audit log has been altered', body: `The tamper check on the audit log failed at record ${seq}. Somebody with access to the database has changed or removed a record. Keep the database as it is and ask your technical contact to investigate.`,
      });
    }
    return seq;
  }

  /** Uploads nobody attached to anything within two days. */
  clearUnattached(): Promise<number> {
    return this.files.clearAbandoned(2);
  }
}
