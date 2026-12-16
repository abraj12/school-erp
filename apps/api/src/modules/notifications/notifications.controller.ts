import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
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
  @Post(':id/read')
  @HttpCode(204)
  async read(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    await this.notifications.markRead(id, ctx);
  }
}
