import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { startWorkerFor } from './worker.run.js';

const app = await NestFactory.createApplicationContext(AppModule);
const worker = await startWorkerFor(app);
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void worker.close().then(() => app.close()));
}
