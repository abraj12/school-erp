import { RequestMethod, type INestApplication } from '@nestjs/common';
import { API_PREFIX } from '@erp/contracts';
import cookieParser from 'cookie-parser';
import type { NextFunction, Response } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import type { Config } from './common/config.js';
import { ErrorFilter } from './common/error.filter.js';
import type { AppRequest } from './common/request-context.js';
import { CONFIG } from './common/tokens.js';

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
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
}
