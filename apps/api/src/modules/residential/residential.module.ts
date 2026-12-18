import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { HostelController, Hostels } from './hostel.js';
import { Mess, MessController } from './mess.js';
import { Transport, TransportController } from './transport.js';
import { TripAutomation } from './trip-automation.js';

@Module({
  imports: [FinanceModule, IamModule, NotificationsModule],
  controllers: [TransportController, HostelController, MessController],
  providers: [Transport, TripAutomation, Hostels, Mess],
  exports: [TripAutomation],
})
export class ResidentialModule {}
