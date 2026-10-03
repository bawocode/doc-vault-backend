import { Controller, Get, HttpStatus, INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppError, ErrorEnvelopeFilter } from './error-envelope.filter.js';
import { RequestIdMiddleware } from './request-id.middleware.js';

@Controller()
class ThrowingController {
  @Get('app') app(): never {
    throw new AppError(HttpStatus.CONFLICT, 'CONFLICT_STATE', 'Only failed documents can be retried.', {
      status: 'ready',
    });
  }
  @Get('http') http(): never {
    throw new NotFoundException('Document not found');
  }
  @Get('boom') boom(): never {
    throw new Error('db password=hunter2 leaked in stack');
  }
}

describe('ErrorEnvelopeFilter', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [ThrowingController] }).compile();
    app = mod.createNestApplication({ logger: false });
    const mw = new RequestIdMiddleware();
    app.use(mw.use.bind(mw));
    app.useGlobalFilters(new ErrorEnvelopeFilter());
    await app.init();
  });
  afterAll(() => app.close());

  it('renders AppError with its code, details and the request id', async () => {
    const res = await request(app.getHttpServer()).get('/app').set('X-Request-Id', 'req-12345678');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'CONFLICT_STATE',
        message: 'Only failed documents can be retried.',
        details: { status: 'ready' },
        requestId: 'req-12345678',
      },
    });
  });

  it('maps framework HttpExceptions to default codes', async () => {
    const res = await request(app.getHttpServer()).get('/http');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Document not found' });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('hides internal error details', async () => {
    const res = await request(app.getHttpServer()).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });
});
