import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { FilesModule } from '../files/files.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { Certificates, CertificatesController } from './certificates.js';
import { SchoolDocuments, SchoolDocumentsController } from './documents.js';
import { Events, EventsController } from './events.js';
import { Sync, SyncController } from './sync.js';
import { ExamSeating, ExamSeatingController } from './exam-seating.js';
import { Exams, ExamsController } from './exams.js';
import { HomeworkController, HomeworkService } from './homework.js';
import { Promotion, PromotionController } from './promotion.js';
import { ReportCards, ReportCardsController } from './report-cards.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { Timetables, TimetablesController } from './timetable.js';

@Module({
  imports: [FinanceModule, FilesModule, NotificationsModule, AttendanceModule, IamModule],
  controllers: [TimetablesController, ExamsController, ExamSeatingController, ReportCardsController, HomeworkController, PromotionController, EventsController, CertificatesController, SchoolDocumentsController, SyncController],
  providers: [Timetables, Exams, ExamSeating, ReportCards, HomeworkService, Promotion, Events, Certificates, SchoolDocuments, Sync],
})
export class LearningModule {}
