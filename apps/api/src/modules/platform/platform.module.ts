import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { HealthController } from './http/health.controller.js';
import { PlatformController } from './http/platform.controller.js';
import { NightlyChecks } from './nightly-checks.js';
import { SchoolLogo, SchoolLogoController } from './school-logo.js';
import { SetupStatus, SetupStatusController } from './setup-status.js';

@Module({ imports: [FilesModule, NotificationsModule], controllers: [HealthController, PlatformController, SchoolLogoController, SetupStatusController], providers: [NightlyChecks, SchoolLogo, SetupStatus], exports: [NightlyChecks] })
export class PlatformModule {}
