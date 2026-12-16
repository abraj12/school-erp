import { DevicesController } from './devices.controller.js';
import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AbsenceAlerts } from './absence-alerts.js';
import { DeliveryLogController, NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  imports: [IamModule],
  controllers: [NotificationsController, DeliveryLogController, DevicesController],
  providers: [NotificationsService, AbsenceAlerts],
  exports: [NotificationsService, AbsenceAlerts],
})
export class NotificationsModule {}
