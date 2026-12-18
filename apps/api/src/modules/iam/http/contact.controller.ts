import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { contactCodeSchema, contactVerifySchema } from '@erp/contracts';
import type { z } from 'zod';
import { Auth, CurrentActor, type Actor, type AuthContext } from '../../../common/request-context.js';
import { Valid } from '../../../common/zod.js';
import { ContactService } from '../application/contact.service.js';
import { Authenticated } from './decorators.js';

/** The service decides who may use these: guardians only, and only for their own details. */
@Controller('me/contact')
export class ContactController {
  constructor(private readonly contact: ContactService) {}

  @Authenticated()
  @Post('code')
  @HttpCode(200)
  code(@Body(new Valid(contactCodeSchema)) b: z.output<typeof contactCodeSchema>, @Auth() ctx: AuthContext) {
    return this.contact.requestCode(ctx, b);
  }

  @Authenticated()
  @Post('verify')
  @HttpCode(200)
  verify(@Body(new Valid(contactVerifySchema)) b: z.output<typeof contactVerifySchema>, @Auth() ctx: AuthContext, @CurrentActor() actor: Actor) {
    return this.contact.verify(ctx, b, actor);
  }
}
