import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { OperationsModule } from '../operations/operations.module.js';
import { ResidentialModule } from '../residential/residential.module.js';
import { MobileController, MobileSync } from './mobile-sync.js';

@Module({
  imports: [AttendanceModule, IamModule, OperationsModule, ResidentialModule],
  controllers: [MobileController],
  providers: [MobileSync],
})
export class MobileModule {}
