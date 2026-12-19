import { Invoices } from './modules/finance/invoices.js';
import { ComplaintEscalation } from './modules/operations/complaint-escalation.js';
import { NightlyChecks } from './modules/platform/nightly-checks.js';
import { HostelWatch } from './modules/residential/hostel-watch.js';
import { TripAutomation } from './modules/residential/trip-automation.js';
import { StaffDocumentReminders } from './modules/operations/staff-document-reminders.js';
import { ScheduledAnnouncements } from './modules/announcements/scheduled.js';
import { ScheduledReports } from './modules/engagement/reports.js';
import type { INestApplicationContext } from '@nestjs/common';
import type { Config } from './common/config.js';
import type { Db } from './common/db.js';
import { CONFIG, DB } from './common/tokens.js';
import { FilesService } from './modules/files/application/files.service.js';
import { OnlinePayments } from './modules/finance/online.js';
import { Reminders } from './modules/finance/reminders.js';
import { AbsenceAlerts } from './modules/notifications/absence-alerts.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { startWorker } from './worker.setup.js';

export function startWorkerFor(app: INestApplicationContext) {
  return startWorker({
    db: app.get<Db>(DB),
    redisUrl: app.get<Config>(CONFIG).REDIS_URL,
    files: app.get(FilesService),
    notifications: app.get(NotificationsService),
    alerts: app.get(AbsenceAlerts),
    reminders: app.get(Reminders), reports: app.get(ScheduledReports),
    online: app.get(OnlinePayments),
    scheduled: app.get(ScheduledAnnouncements), documents: app.get(StaffDocumentReminders), complaints: app.get(ComplaintEscalation), trips: app.get(TripAutomation), hostels: app.get(HostelWatch), nightly: app.get(NightlyChecks), invoices: app.get(Invoices),
  });
}
