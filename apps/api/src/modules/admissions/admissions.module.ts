import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AdmissionsController } from './admissions.controller.js';
import { ApplicationsService } from './applications.service.js';
import { EnquiriesService } from './enquiries.service.js';

@Module({
  imports: [IamModule],
  controllers: [AdmissionsController],
  providers: [ApplicationsService, EnquiriesService],
})
export class AdmissionsModule {}
