import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { HostelController, Hostels } from './hostel.js';
import { Mess, MessController } from './mess.js';
import { Transport, TransportController } from './transport.js';

@Module({
  imports: [FinanceModule, IamModule],
  controllers: [TransportController, HostelController, MessController],
  providers: [Transport, Hostels, Mess],
})
export class ResidentialModule {}
