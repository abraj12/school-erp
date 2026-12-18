import { ContactController } from './http/contact.controller.js';
import { ContactService } from './application/contact.service.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Config } from '../../common/config.js';
import { CONFIG } from '../../common/tokens.js';
import { AccessService } from './application/access.service.js';
import { AuthService } from './application/auth.service.js';
import { MfaService } from './application/mfa.service.js';
import { SessionsService } from './application/sessions.service.js';
import { RolesService } from './application/roles.service.js';
import { UsersService } from './application/users.service.js';
import { AuthController } from './http/auth.controller.js';
import { UsersController } from './http/users.controller.js';
import { AuthGuard } from './http/auth.guard.js';
import { MESSENGER } from './infra/messenger.js';
import { buildMessenger } from './infra/messenger.factory.js';
import { RateLimiter } from './infra/rate-limiter.js';

@Module({
  controllers: [AuthController, UsersController, ContactController],
  providers: [
    AccessService,
    AuthService,
    MfaService,
    SessionsService,
    RateLimiter,
    ContactService,
    RolesService,
    UsersService,
    { provide: APP_GUARD, useClass: AuthGuard },
    {
      provide: MESSENGER,
      inject: [CONFIG],
      useFactory: (c: Config) => buildMessenger(c),
    },
  ],
  exports: [AccessService, ContactService, SessionsService, RateLimiter, MESSENGER],
})
export class IamModule {}
