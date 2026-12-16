import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AI_PROVIDER, disabledProvider } from './ai.js';
import { Devices, DevicesController } from './devices.js';
import { Insights, InsightsController } from './insights.js';

@Module({
  imports: [IamModule],
  controllers: [DevicesController, InsightsController],
  providers: [Devices, Insights, { provide: AI_PROVIDER, useFactory: disabledProvider }],
})
export class IntelligenceModule {}
