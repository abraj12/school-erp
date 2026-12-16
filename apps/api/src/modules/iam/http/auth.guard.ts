import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Config } from '../../../common/config.js';
import { safeEqual } from '../../../common/crypto.js';
import { AppError, errors } from '../../../common/errors.js';
import type { AppRequest } from '../../../common/request-context.js';
import { CONFIG } from '../../../common/tokens.js';
import { AccessService } from '../application/access.service.js';
import { MfaService } from '../application/mfa.service.js';
import { SessionsService } from '../application/sessions.service.js';
import { ROUTE_ACCESS, type RouteAccess } from './decorators.js';

export const sessionCookieName = (c: Config) =>
  c.NODE_ENV === 'production' || c.NODE_ENV === 'staging' ? '__Host-erp_session' : 'erp_session';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionsService,
    private readonly access: AccessService,
    private readonly mfa: MfaService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const route = this.reflector.getAllAndOverride<RouteAccess | undefined>(ROUTE_ACCESS, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    // Deny by default: a route that declares nothing is unreachable.
    if (!route) throw errors.forbidden();

    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const unsafe = !SAFE.has(req.method);
    const origin = req.get('origin');
    if (unsafe && origin !== undefined && origin !== this.config.APP_ORIGIN) throw this.csrf();
    if (route.kind === 'public') return true;

    const bearer = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    const cookie = (req.cookies as Record<string, string> | undefined)?.[sessionCookieName(this.config)];
    const token = bearer ?? cookie;
    if (!token) throw errors.unauthenticated();

    const session = await this.sessions.resolve(token);
    if (!bearer && unsafe) {
      const sent = req.get('x-csrf-token') ?? '';
      if (origin === undefined || !safeEqual(sent, this.sessions.csrfToken(session.auth.tokenHash))) throw this.csrf();
    }
    req.auth = session.auth;

    if (route.kind === 'authenticated' && route.allowBeforeMfaSetup) return true;

    const access = await this.access.forUser(session.auth.userId);
    if (!session.mfaVerified && (access.mfaRequiredByRole || (await this.mfa.isEnrolled(session.auth.userId)))) {
      throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Set up two-step sign-in to continue.');
    }
    // Narrower scopes (own, assigned, ...) do not open an endpoint until it enforces that scope itself.
    const schoolWide = new Set([...access.permissions].filter(([, s]) => s.has('ALL')).map(([key]) => key));
    req.auth = { ...session.auth, permissions: schoolWide };
    if (route.kind === 'permission' && !route.scopes.some((s) => access.permissions.get(route.key)?.has(s))) {
      throw errors.forbidden();
    }
    return true;
  }

  private csrf() {
    return new AppError(403, 'CSRF_FAILED', 'This request could not be verified. Reload the page and try again.');
  }
}
