import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { z } from 'zod';
import type { Config } from '../../common/config.js';
import { sha256 } from '../../common/crypto.js';
import type { Db } from '../../common/db.js';
import { errors } from '../../common/errors.js';
import { Auth, type AuthContext } from '../../common/request-context.js';
import { CONFIG, DB } from '../../common/tokens.js';
import { Valid } from '../../common/zod.js';
import { Authenticated, Public } from '../iam/http/decorators.js';

const registerDeviceSchema = z.object({
  label: z.string().trim().min(1).max(100),
  platform: z.enum(['android', 'ios']),
  pushToken: z.string().min(16).max(4096),
});

@Controller()
export class DevicesController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** A push token identifies one installation. Whoever registered it last owns it, so a shared phone follows its user. */
  @Authenticated()
  @Post('devices')
  register(@Body(new Valid(registerDeviceSchema)) b: z.output<typeof registerDeviceSchema>, @Auth() ctx: AuthContext) {
    const data = { label: b.label, platform: b.platform, pushToken: b.pushToken, ownerUserId: ctx.userId, revokedAt: null, lastSeenAt: new Date() };
    const deviceTokenHash = sha256(b.pushToken);
    return this.db.device.upsert({
      where: { deviceTokenHash },
      create: { ...data, kind: 'PERSONAL', deviceTokenHash },
      update: data,
      select: { id: true },
    });
  }

  @Authenticated()
  @Delete('devices/:id')
  @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Auth() ctx: AuthContext) {
    const r = await this.db.device.updateMany({ where: { id, ownerUserId: ctx.userId, kind: 'PERSONAL', revokedAt: null }, data: { revokedAt: new Date(), pushToken: null } });
    if (r.count === 0) throw errors.notFound();
  }

  /** Asked by the app at launch, before sign-in. Reveals nothing but a version number. */
  @Public()
  @Get('mobile/min-version')
  minVersion() {
    return { minimumVersion: this.config.MOBILE_MIN_VERSION };
  }
}
