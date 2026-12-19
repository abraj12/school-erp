import { FilesModule } from '../files/files.module.js';
import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { StaffModule } from '../staff/staff.module.js';
import { CampusController, GatePasses, Safety, Visitors } from './campus.js';
import { MaterialPassController, MaterialPasses } from './material-passes.js';
import { CareController, Complaints, Health } from './care.js';
import { IdCards, IdCardsController } from './id-cards.js';
import { ComplaintEscalation } from './complaint-escalation.js';
import { StaffPhotos, StaffPhotosController } from './staff-photos.js';
import { StaffDocumentReminders } from './staff-document-reminders.js';
import { Duties, StaffLeave, StaffTime, StaffTimeController } from './hr.js';
import { Library, LibraryController } from './library.js';
import { Maintenance, MaintenanceController } from './maintenance.js';
import { Payroll, PayrollController } from './payroll.js';
import { Procurement, ProcurementController } from './procurement.js';
import { Recruitment, RecruitmentController } from './recruitment.js';

@Module({
  imports: [FilesModule, FinanceModule, IamModule, NotificationsModule, StaffModule],
  controllers: [StaffPhotosController, StaffTimeController, RecruitmentController, PayrollController, ProcurementController, MaintenanceController, LibraryController, CampusController, MaterialPassController, CareController, IdCardsController],
  providers: [ComplaintEscalation, StaffPhotos, StaffDocumentReminders, StaffTime, StaffLeave, Duties, Recruitment, Payroll, Procurement, Maintenance, Library, Visitors, GatePasses, MaterialPasses, Safety, Health, Complaints, IdCards],
  exports: [StaffDocumentReminders, ComplaintEscalation, GatePasses],
})
export class OperationsModule {}
