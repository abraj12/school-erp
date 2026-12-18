import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { notificationPreferencesSchema } from '@erp/contracts';
import type { z } from 'zod';
import { Valid } from '../../common/zod.js';
import { Auth, type AuthContext } from '../../common/request-context.js';
import { Authenticated, RequirePermission } from '../iam/http/decorators.js';
import { NotificationsService } from './notifications.service.js';

@Controller('notification-deliveries')
export class DeliveryLogController {
  constructor(private readonly notifications: NotificationsService) {}

  @RequirePermission('notification_deliveries.read')
  @Get()
  async list() {
    return { items: await this.notifications.deliveryLog(), nextCursor: null };
  }
}

@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Authenticated()
  @Get()
  list(@Auth() ctx: AuthContext) {
    return this.notifications.listFor(ctx);
  }

  @Authenticated()
  @Get('/preferences')
  preferences(@Auth() ctx: AuthContext) {
    return this.notifications.preferencesOf(ctx.personId);
  }

  @Authenticated()
  @Put('/preferences')
  setPreferences(@Body(new Valid(notificationPreferencesSchema)) b: z.output<typeof notificationPreferencesSchema>, @Auth() ctx: AuthContext) {
    return this.notifications.setPreferences(ctx.personId, b, ctx.userId);
  }

  @Authenticated()
  @Post(':id/read')
  @HttpCode(204)
  async read(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    await this.notifications.markRead(id, ctx);
  }
}
