import { ComplaintEscalation } from './modules/operations/complaint-escalation.js';
import type { NightlyChecks } from './modules/platform/nightly-checks.js';
import type { HostelWatch } from './modules/residential/hostel-watch.js';
import type { TripAutomation } from './modules/residential/trip-automation.js';
import { StaffDocumentReminders } from './modules/operations/staff-document-reminders.js';
import { ScheduledAnnouncements } from './modules/announcements/scheduled.js';
import type { ScheduledReports } from './modules/engagement/reports.js';
import { Logger } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Db } from './common/db.js';
import type { FilesService } from './modules/files/application/files.service.js';
import type { AbsenceAlerts } from './modules/notifications/absence-alerts.js';
import type { NotificationsService } from './modules/notifications/notifications.service.js';
import type { OnlinePayments } from './modules/finance/online.js';
import type { Invoices } from './modules/finance/invoices.js';
import type { Reminders } from './modules/finance/reminders.js';
import { OutboxRelay } from './modules/platform/events/outbox.js';

type Handler = (aggregateId: string, jobId: string) => Promise<void>;

function connectionFrom(redisUrl: string) {
  const u = new URL(redisUrl);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

export async function startWorker(
  deps: { db: Db; redisUrl: string; files: FilesService; notifications: NotificationsService; alerts: AbsenceAlerts; reminders?: Reminders; invoices?: Invoices; online?: OnlinePayments; reports?: ScheduledReports; scheduled?: ScheduledAnnouncements; documents?: StaffDocumentReminders; complaints?: ComplaintEscalation; trips?: TripAutomation; hostels?: HostelWatch; nightly?: NightlyChecks },
  options: { pollMs: number } = { pollMs: 1000 },
) {
  const log = new Logger('Worker');
  const connection = connectionFrom(deps.redisUrl);
  const queue = new Queue('events', { connection });
  const relay = new OutboxRelay(deps.db, queue);

  // Event type -> handler. Handlers must be idempotent: delivery is at-least-once.
  const handlers: Record<string, Handler> = {
    'file.uploaded': (id) => deps.files.process(id),
    'webhook.received': (id) => deps.notifications.processWebhook(id),
    'teaching_assignment.created': (id) => deps.notifications.teachingAssignmentCreated(id),
    'notification.delivery.queued': (id) => deps.notifications.send(id),
    'announcement.published': (id) => deps.notifications.announcementPublished(id),
    'invoice.issued': (id) => deps.notifications.invoiceIssued(id),
    'invoice_run.approved': async (id) => void (await deps.invoices?.execute(id)),
    'payment.captured': (id) => deps.notifications.paymentCaptured(id),
    'report_card.published': (id) => deps.notifications.reportCardPublished(id),
    'event.changed': (id) => deps.notifications.eventChanged(id),
    'gate_pass.used': (id) => deps.notifications.gatePassUsed(id),
    'boarding.recorded': (id) => deps.notifications.boardingRecorded(id),
    'hostel.residents_missing': (id) => deps.notifications.residentsMissing(id),
    'emergency.broadcast': (id) => deps.notifications.emergencyBroadcast(id),
    'announcement.retracted': (id) => deps.notifications.announcementRetracted(id),
    'attendance.changed': async (id, jobId) => {
      await queue.add(
        'attendance.alerts.due',
        { aggregateId: id },
        {
          jobId: `alerts-${jobId}`,
          delay: await deps.alerts.holdMs(),
          attempts: 6,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: { age: 86_400 },
        },
      );
    },
    'attendance.alerts.due': (id) => deps.alerts.run(id),
  };
  const worker = new Worker(
    'events',
    async (job) => {
      await handlers[job.name]?.((job.data as { aggregateId: string }).aggregateId, job.id!);
    },
    { connection, concurrency: 5 },
  );
  worker.on('failed', (job, err) => {
    log.warn(`${job?.name} ${job?.id} failed: ${err.message}`);
    if (job?.name === 'notification.delivery.queued' && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void deps.notifications.giveUp((job.data as { aggregateId: string }).aggregateId);
    }
  });
  await worker.waitUntilReady();

  let stopped = false;
  let timer: NodeJS.Timeout;
  let running: Promise<void> = Promise.resolve();
  const tick = () => {
    running = relay
      .drain()
      .then(() => undefined)
      .catch((e: unknown) => log.error(`outbox relay: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, options.pollMs);
      });
  };
  tick();

  const partitions = () =>
    deps.db.$executeRaw`SELECT ensure_time_partitions(3)`.catch((e: unknown) =>
      log.error(`partition maintenance failed: ${String(e)}`),
    );
  await partitions();
  const partitionTimer = setInterval(() => void partitions(), 6 * 60 * 60 * 1000);

  // Checked every half hour; only raises reminders during the Indian daytime, and each at most once.
  const remind = () => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
    if (hour < 9 || hour >= 19) return;
    deps.reminders?.run().catch((e: unknown) => log.error(`reminders failed: ${String(e)}`));
    deps.complaints?.run().catch((e: unknown) => log.error(`complaint escalation failed: ${String(e)}`));
    deps.documents?.run().catch((e: unknown) => log.error(`staff document reminders failed: ${String(e)}`));
    deps.reports?.runDue().catch((e: unknown) => log.error(`scheduled reports failed: ${String(e)}`));
  };
  const reminderTimer = setInterval(remind, 30 * 60 * 1000);
  // Scheduled announcements go out within a minute of their time; held messages leave when quiet hours end.
  const scheduleTimer = setInterval(() => {
    deps.scheduled?.publishDue().catch((e: unknown) => log.error(`scheduled announcements failed: ${String(e)}`));
    deps.notifications.releaseHeld().catch((e: unknown) => log.error(`releasing held messages failed: ${String(e)}`));
    deps.trips?.watch().catch((e: unknown) => log.error(`trip watch failed: ${String(e)}`));
    deps.hostels?.rollCalls().catch((e: unknown) => log.error(`roll call watch failed: ${String(e)}`));
  }, 60 * 1000);
  // Today's trips are made as soon as the worker is up and then checked every ten minutes; making them is safe to repeat.
  const makeTrips = () => deps.trips?.schedule().catch((e: unknown) => log.error(`trip scheduling failed: ${String(e)}`));
  void makeTrips();
  const sweepTimer = setInterval(() => {
    deps.online?.sweep().catch((e: unknown) => log.error(`payment sweep failed: ${String(e)}`));
    void makeTrips();
    // Between two and three in the night, Indian time. Both checks are safe to repeat, so the six runs in that hour do no harm.
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
    if (hour === 2) {
      deps.nightly?.auditChain().catch((e: unknown) => log.error(`audit check failed: ${String(e)}`));
      deps.nightly?.clearUnattached().catch((e: unknown) => log.error(`upload clean-up failed: ${String(e)}`));
    }
  }, 10 * 60 * 1000);

  return {
    close: async () => {
      stopped = true;
      clearInterval(reminderTimer);
      clearInterval(sweepTimer);
      clearInterval(scheduleTimer);
      clearTimeout(timer);
      clearInterval(partitionTimer);
      await running;
      await worker.close();
      await queue.close();
    },
  };
}
