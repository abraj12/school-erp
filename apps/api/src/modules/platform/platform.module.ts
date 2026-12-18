import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { HealthController } from './http/health.controller.js';
import { PlatformController } from './http/platform.controller.js';
import { NightlyChecks } from './nightly-checks.js';

@Module({ imports: [FilesModule, NotificationsModule], controllers: [HealthController, PlatformController], providers: [NightlyChecks], exports: [NightlyChecks] })
export class PlatformModule {}
