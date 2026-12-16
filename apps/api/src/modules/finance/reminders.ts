import { Body, Controller, Get, Inject, Injectable, Param, Put } from '@nestjs/common';
import { reminderRuleSchema, type ReminderRuleView } from '@erp/contracts';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../common/clock.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { CurrentActor, type Actor } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Prisma } from '../../generated/prisma/client.js';
import { audit } from '../audit/index.js';
import { day, istDate } from '../calendar/working-days.js';
import { RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const DEFAULTS: ReminderRuleView[] = [
  { key: 'fee_due_soon', offsetDays: 3, enabled: true },
  { key: 'fee_overdue', offsetDays: 7, enabled: true },
];

@Injectable()
export class Reminders {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: NotificationsService,
  ) {}

  private async ensureRules() {
    for (const r of DEFAULTS) {
      await this.db.$executeRaw`
        INSERT INTO reminder_rules (key, offset_days) VALUES (${r.key}, ${r.offsetDays}) ON CONFLICT (key) DO NOTHING`;
    }
    return this.db.reminderRule.findMany({ orderBy: { key: 'asc' } });
  }

  async rules(): Promise<ReminderRuleView[]> {
    return (await this.ensureRules()).map((r) => ({ key: r.key, offsetDays: r.offsetDays, enabled: r.enabled }));
  }

  async update(key: string, input: z.output<typeof reminderRuleSchema>, actor: Actor): Promise<ReminderRuleView> {
    const rule = (await this.ensureRules()).find((r) => r.key === key);
    if (!rule) throw errors.notFound();
    await this.db.$transaction(async (tx) => {
      await tx.reminderRule.update({ where: { id: rule.id }, data: { ...input, updatedBy: actor.userId } });
      await audit(tx, actor, { action: 'reminder_rule.changed', entityType: 'reminder_rule', entityId: rule.id, after: input });
    });
    return { key, ...input };
  }

  /** Open invoices a rule applies to today, each with the occurrence it would be sent as. */
  private async targets(rule: { key: string; offsetDays: number }) {
    const today = istDate(this.clock.now());
    const at = Date.parse(today);
    const plus = (days: number) => new Date(at + days * 86_400_000);
    const invoices = await this.db.invoice.findMany({
      where: {
        status: { in: ['ISSUED', 'PARTIALLY_PAID'] },
        dueDate: rule.key === 'fee_due_soon' ? { gte: new Date(today), lte: plus(rule.offsetDays) } : { lte: plus(-rule.offsetDays) },
      },
      select: { id: true, dueDate: true },
    });
    return invoices.map((i) => {
      const overdue = Math.floor((at - Date.parse(day(i.dueDate))) / 86_400_000);
      return { id: i.id, occurrence: rule.key === 'fee_due_soon' ? 'due-soon' : `overdue-${Math.floor(overdue / Math.max(rule.offsetDays, 1))}` };
    });
  }

  async dryRun(key: string): Promise<{ invoices: number }> {
    const rule = (await this.ensureRules()).find((r) => r.key === key);
    if (!rule) throw errors.notFound();
    let n = 0;
    for (const target of await this.targets(rule)) {
      if (!(await this.db.reminderDispatch.count({ where: { ruleId: rule.id, targetId: target.id, occurrenceKey: target.occurrence } }))) n++;
    }
    return { invoices: n };
  }

  /** Raises every reminder that is due and has not been raised before. Returns how many. Safe to run at any time. */
  async run(): Promise<number> {
    let sent = 0;
    for (const rule of await this.ensureRules()) {
      if (!rule.enabled) continue;
      for (const target of await this.targets(rule)) {
        try {
          // C-18: the unique index is the claim. Whoever inserts it sends the reminder.
          await this.db.reminderDispatch.create({ data: { ruleId: rule.id, targetType: 'invoice', targetId: target.id, occurrenceKey: target.occurrence } });
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
          throw e;
        }
        await this.notifications.feeReminder(target.id, rule.key === 'fee_due_soon' ? 'due_soon' : 'overdue', target.occurrence);
        sent++;
      }
    }
    return sent;
  }
}

@Controller('reminder-rules')
export class RemindersController {
  constructor(private readonly reminders: Reminders) {}

  @RequirePermission('reminders.manage')
  @Get()
  async rules() {
    return { items: await this.reminders.rules(), nextCursor: null };
  }

  @RequirePermission('reminders.manage')
  @Put(':key')
  update(@Param('key') key: string, @Body(new Valid(reminderRuleSchema)) b: z.output<typeof reminderRuleSchema>, @CurrentActor() actor: Actor) {
    return this.reminders.update(key, b, actor);
  }

  @RequirePermission('reminders.manage')
  @Get(':key/dry-run')
  dryRun(@Param('key') key: string) {
    return this.reminders.dryRun(key);
  }
}
