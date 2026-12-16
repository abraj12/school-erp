import { Module } from '@nestjs/common';
import { HealthController } from './http/health.controller.js';
import { PlatformController } from './http/platform.controller.js';

@Module({ controllers: [HealthController, PlatformController] })
export class PlatformModule {}
