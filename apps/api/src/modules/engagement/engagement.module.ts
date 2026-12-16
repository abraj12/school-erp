import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { Messaging, MessagingController } from './messaging.js';
import { OnlineLearning, OnlineLearningController } from './online-learning.js';
import { PublicContent, PublicContentController } from './public-content.js';
import { ReportSchedulesController, ScheduledReports } from './reports.js';
import { StaffAndLabs, StaffAndLabsController } from './staff-and-labs.js';

@Module({
  imports: [IamModule, NotificationsModule],
  controllers: [MessagingController, OnlineLearningController, PublicContentController, StaffAndLabsController, ReportSchedulesController],
  providers: [Messaging, OnlineLearning, PublicContent, StaffAndLabs, ScheduledReports],
  exports: [ScheduledReports],
})
export class EngagementModule {}
