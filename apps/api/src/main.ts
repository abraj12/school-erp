import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import type { Config } from './common/config.js';
import { CONFIG } from './common/tokens.js';
import { startWorkerFor } from './worker.run.js';

const app = await NestFactory.create(AppModule, { rawBody: true });
configureApp(app);
const config = app.get<Config>(CONFIG);
// Locally one process is enough. Staging and production run `worker.js` as its own service.
if (config.NODE_ENV === 'development') await startWorkerFor(app);
await app.listen(config.PORT);
