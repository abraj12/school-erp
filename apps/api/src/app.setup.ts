import { RequestMethod, type INestApplication } from '@nestjs/common';
import { API_PREFIX } from '@erp/contracts';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import type { NextFunction, Response } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import type { Config } from './common/config.js';
import { ErrorFilter } from './common/error.filter.js';
import type { AppRequest } from './common/request-context.js';
import { CONFIG } from './common/tokens.js';
import { AccessService } from './modules/iam/application/access.service.js';
import { SessionsService } from './modules/iam/application/sessions.service.js';
import { sessionCookieName } from './modules/iam/http/auth.guard.js';

export function configureApp(app: INestApplication): void {
  const config = app.get<Config>(CONFIG);
  const express = app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void };
  express.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use((req: AppRequest, res: Response, next: NextFunction) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(helmet());
  app.use(cookieParser());
  // Every request is held to 100 KB except these, and these only for somebody allowed to make them.
  // Wrapped: Nest skips registering its own body parser for every route if it finds a middleware named jsonParser.
  const larger = [
    { path: /^\/imports\/(students|staff)$/, permission: 'data.import', parse: json({ limit: '5mb' }) },
    { path: /^\/albums\/[^/]+\/photos$/, permission: 'gallery.manage', parse: json({ limit: '1mb' }) },
    { path: /^\/website\/pages\/[^/]+\/image$/, permission: 'website.manage', parse: json({ limit: '1mb' }) },
  ];
  const sessions = app.get(SessionsService, { strict: false });
  const access = app.get(AccessService, { strict: false });
  const allowance = async (req: AppRequest) => {
    const rule = req.method === 'POST' ? larger.find((r) => r.path.test(req.path)) : undefined;
    if (!rule) return null;
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1] ?? (req.cookies as Record<string, string> | undefined)?.[sessionCookieName(config)];
    if (!token) return null;
    try {
      const { auth } = await sessions.resolve(token);
      return (await access.forUser(auth.userId)).permissions.get(rule.permission)?.has('ALL') === true ? rule : null;
    } catch {
      return null;
    }
  };
  // Bodies are read before guards run, so who gets the higher limit is decided here. Everyone else falls
  // through to the ordinary 100 KB parser; the route's guard still does the real authorisation, CSRF and MFA.
  // The parsers are called from inside this function: Nest skips its own body parser if it finds one mounted by name.
  app.use(`/${API_PREFIX}`, (req: AppRequest, res: Response, next: NextFunction) => {
    void allowance(req).then((rule) => (rule ? rule.parse(req, res, next) : next()));
  });
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
}
