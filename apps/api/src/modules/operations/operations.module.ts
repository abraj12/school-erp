import { FilesModule } from '../files/files.module.js';
import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { CampusController, GatePasses, Safety, Visitors } from './campus.js';
import { CareController, Complaints, Health } from './care.js';
import { IdCards, IdCardsController } from './id-cards.js';
import { Duties, StaffLeave, StaffTime, StaffTimeController } from './hr.js';
import { Library, LibraryController } from './library.js';
import { Maintenance, MaintenanceController } from './maintenance.js';
import { Payroll, PayrollController } from './payroll.js';
import { Procurement, ProcurementController } from './procurement.js';
import { Recruitment, RecruitmentController } from './recruitment.js';

@Module({
  imports: [FilesModule, FinanceModule, IamModule, NotificationsModule, StaffModule],
  controllers: [StaffTimeController, RecruitmentController, PayrollController, ProcurementController, MaintenanceController, LibraryController, CampusController, CareController, IdCardsController],
  providers: [StaffTime, StaffLeave, Duties, Recruitment, Payroll, Procurement, Maintenance, Library, Visitors, GatePasses, Safety, Health, Complaints, IdCards],
})
export class OperationsModule {}
