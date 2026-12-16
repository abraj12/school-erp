import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaConfirmSchema,
  mfaVerifySchema,
  otpRequestSchema,
  otpVerifySchema,
  resetPasswordSchema,
  type ClientKind,
  type SignInResult,
} from '@erp/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import type { Config } from '../../../common/config.js';
import { Auth, CurrentActor, Req, type Actor, type AppRequest, type AuthContext } from '../../../common/request-context.js';
import { CONFIG } from '../../../common/tokens.js';
import { Valid } from '../../../common/zod.js';
import { AuthService, type Origin, type SignInOutcome } from '../application/auth.service.js';
import { MfaService } from '../application/mfa.service.js';
import { SessionsService } from '../application/sessions.service.js';
import { sessionCookieName } from './auth.guard.js';
import { Authenticated, Public } from './decorators.js';

const origin = (req: AppRequest): Origin => ({ ip: req.ip ?? '0.0.0.0', userAgent: req.get('user-agent') ?? '' });

@Controller()
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly mfa: MfaService,
    private readonly sessions: SessionsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private cookieOptions() {
    const secure = this.config.NODE_ENV === 'production' || this.config.NODE_ENV === 'staging';
    return { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };
  }

  private respond(res: Response, client: ClientKind, out: SignInOutcome): SignInResult {
    if (out.status === 'MFA_REQUIRED') return out;
    if (client === 'mobile') return out;
    res.cookie(sessionCookieName(this.config), out.token, this.cookieOptions());
    return { status: 'SIGNED_IN', csrfToken: out.csrfToken };
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body(new Valid(loginSchema)) b: z.infer<typeof loginSchema>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, b.client, await this.auth.login(b.identifier, b.password, b.client, origin(req)));
  }

  @Public()
  @Post('auth/mfa/verify')
  @HttpCode(200)
  async verifyMfa(
    @Body(new Valid(mfaVerifySchema)) b: z.infer<typeof mfaVerifySchema>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, b.client, await this.auth.completeMfa(b.challengeToken, b, b.client, origin(req)));
  }

  @Authenticated({ allowBeforeMfaSetup: true })
  @Post('auth/mfa/setup')
  @HttpCode(200)
  async setupMfa(@Auth() ctx: AuthContext) {
    const me = await this.auth.me(ctx);
    return this.mfa.setup(ctx.userId, me.loginIdentifier);
  }

  @Authenticated({ allowBeforeMfaSetup: true })
  @Post('auth/mfa/confirm')
  @HttpCode(200)
  async confirmMfa(
    @Auth() ctx: AuthContext,
    @CurrentActor() actor: Actor,
    @Body(new Valid(mfaConfirmSchema)) b: z.infer<typeof mfaConfirmSchema>,
  ) {
    return { recoveryCodes: await this.mfa.confirm(ctx, actor, b.code) };
  }

  @Authenticated({ allowBeforeMfaSetup: true })
  @Get('me')
  me(@Auth() ctx: AuthContext) {
    return this.auth.me(ctx);
  }

  @Authenticated({ allowBeforeMfaSetup: true })
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Auth() ctx: AuthContext, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revokeOwn(ctx.userId, ctx.sessionId, 'logout');
    res.clearCookie(sessionCookieName(this.config), this.cookieOptions());
  }

  @Authenticated()
  @Get('auth/sessions')
  async list(@Auth() ctx: AuthContext) {
    return { items: await this.sessions.list(ctx.userId, ctx.sessionId), nextCursor: null };
  }

  @Authenticated()
  @Delete('auth/sessions/:id')
  @HttpCode(204)
  async revoke(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.sessions.revokeOwn(ctx.userId, id, 'revoked_by_user');
  }

  @Authenticated()
  @Post('auth/password/change')
  @HttpCode(204)
  async changePassword(
    @Auth() ctx: AuthContext,
    @CurrentActor() actor: Actor,
    @Body(new Valid(changePasswordSchema)) b: z.infer<typeof changePasswordSchema>,
  ) {
    await this.auth.changePassword(ctx, actor, b.currentPassword, b.newPassword);
  }

  @Public()
  @Post('auth/password/forgot')
  @HttpCode(202)
  async forgot(@Body(new Valid(forgotPasswordSchema)) b: z.infer<typeof forgotPasswordSchema>) {
    await this.auth.forgotPassword(b.identifier);
    return { status: 'ACCEPTED' };
  }

  @Public()
  @Post('auth/password/reset')
  @HttpCode(204)
  async reset(@CurrentActor() actor: Actor, @Body(new Valid(resetPasswordSchema)) b: z.infer<typeof resetPasswordSchema>) {
    await this.auth.redeemLink('PASSWORD_RESET', b.token, b.newPassword, actor);
  }

  @Public()
  @Post('auth/invite/accept')
  @HttpCode(204)
  async acceptInvite(@CurrentActor() actor: Actor, @Body(new Valid(resetPasswordSchema)) b: z.infer<typeof resetPasswordSchema>) {
    await this.auth.redeemLink('INVITE', b.token, b.newPassword, actor);
  }

  @Public()
  @Post('auth/otp/request')
  @HttpCode(202)
  async otpRequest(@Body(new Valid(otpRequestSchema)) b: z.infer<typeof otpRequestSchema>, @Req() req: AppRequest) {
    await this.auth.requestOtp(b.phone, origin(req));
    return { status: 'ACCEPTED' };
  }

  @Public()
  @Post('auth/otp/verify')
  @HttpCode(200)
  async otpVerify(
    @Body(new Valid(otpVerifySchema)) b: z.infer<typeof otpVerifySchema>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, b.client, await this.auth.verifyOtp(b.phone, b.code, b.client, origin(req)));
  }
}
