import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  personId: string;
  sessionId: string;
  tokenHash: string;
  /** Permission keys the caller holds school-wide (scope ALL). Set by the auth guard. */
  permissions: ReadonlySet<string>;
}

export type AppRequest = Request & { requestId: string; auth?: AuthContext };

export interface Actor {
  userId: string | null;
  requestId: string;
  ip: string | null;
}

export function actorOf(req: AppRequest): Actor {
  return { userId: req.auth?.userId ?? null, requestId: req.requestId, ip: req.ip ?? null };
}

export const Req = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest());
export const Auth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest<AppRequest>().auth,
);
export const CurrentActor = createParamDecorator((_: unknown, ctx: ExecutionContext) =>
  actorOf(ctx.switchToHttp().getRequest<AppRequest>()),
);
