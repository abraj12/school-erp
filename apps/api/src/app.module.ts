import { Module } from '@nestjs/common';
import { CoreModule } from './common/core.module.js';
import { AcademicsModule } from './modules/academics/academics.module.js';
import { StudentsModule } from './modules/students/students.module.js';
import { AttendanceModule } from './modules/attendance/attendance.module.js';
import { StaffModule } from './modules/staff/staff.module.js';
import { CalendarModule } from './modules/calendar/calendar.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { AdmissionsModule } from './modules/admissions/admissions.module.js';
import { AnnouncementsModule } from './modules/announcements/announcements.module.js';
import { FacilitiesModule } from './modules/facilities/facilities.module.js';
import { PortalModule } from './modules/portal/portal.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { LearningModule } from './modules/learning/learning.module.js';
import { EngagementModule } from './modules/engagement/engagement.module.js';
import { IntelligenceModule } from './modules/intelligence/intelligence.module.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { OperationsModule } from './modules/operations/operations.module.js';
import { ResidentialModule } from './modules/residential/residential.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { IamModule } from './modules/iam/iam.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';
import { MobileModule } from './modules/mobile/mobile.module.js';

@Module({ imports: [CoreModule, IamModule, AuditModule, FilesModule, PlatformModule, AcademicsModule, StudentsModule, StaffModule, AttendanceModule, CalendarModule, NotificationsModule, AdmissionsModule, FacilitiesModule, AnnouncementsModule, PortalModule, FinanceModule, LearningModule, OperationsModule, ImportsModule, IntelligenceModule, EngagementModule, ResidentialModule, MobileModule] })
export class AppModule {}
