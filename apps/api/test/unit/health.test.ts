import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { HealthController } from '../../src/modules/platform/http/health.controller.js';

test('GET /health/live answers ok without touching any dependency', async () => {
  const mod = await Test.createTestingModule({ controllers: [HealthController] })
    .useMocker(() => ({}))
    .compile();
  const app = mod.createNestApplication();
  await app.init();
  const res = await request(app.getHttpServer()).get('/health/live');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ status: 'ok' });
  await app.close();
});
