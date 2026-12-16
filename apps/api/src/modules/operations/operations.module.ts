import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { Duties, StaffLeave, StaffTime, StaffTimeController } from './hr.js';
import { Payroll, PayrollController } from './payroll.js';
import { Recruitment, RecruitmentController } from './recruitment.js';

@Module({
  imports: [FinanceModule, IamModule, NotificationsModule, StaffModule],
  controllers: [StaffTimeController, RecruitmentController, PayrollController],
  providers: [StaffTime, StaffLeave, Duties, Recruitment, Payroll],
})
export class OperationsModule {}
