import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AI_PROVIDER, disabledProvider } from './ai.js';
import { Devices, DevicesController } from './devices.js';
import { Insights, InsightsController } from './insights.js';
import { Integrations, IntegrationsController } from './integrations.js';

@Module({
  imports: [IamModule],
  controllers: [DevicesController, InsightsController, IntegrationsController],
  providers: [Devices, Insights, Integrations, { provide: AI_PROVIDER, useFactory: disabledProvider }],
})
export class IntelligenceModule {}
