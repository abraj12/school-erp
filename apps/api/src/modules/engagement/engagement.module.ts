import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { Messaging, MessagingController } from './messaging.js';
import { OnlineLearning, OnlineLearningController } from './online-learning.js';
import { Ptm, PtmController } from './ptm.js';
import { PublicContent, PublicContentController } from './public-content.js';
import { ReportSchedulesController, ScheduledReports } from './reports.js';
import { StaffAndLabs, StaffAndLabsController } from './staff-and-labs.js';

@Module({
  imports: [IamModule, NotificationsModule, FilesModule],
  controllers: [MessagingController, PtmController, OnlineLearningController, PublicContentController, StaffAndLabsController, ReportSchedulesController],
  providers: [Messaging, Ptm, OnlineLearning, PublicContent, StaffAndLabs, ScheduledReports],
  exports: [ScheduledReports],
})
export class EngagementModule {}
