import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from './errors.js';
import type { AppRequest } from './request-context.js';

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('ErrorFilter');

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<AppRequest>();
    let status = 500;
    let code = 'INTERNAL';
    let message = 'Something went wrong on our side. Try again.';
    let details: unknown;
    if (error instanceof AppError) {
      ({ status, code, message, details } = error);
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      code = status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST';
      message = status === 404 ? 'This record does not exist.' : 'The request could not be processed.';
    } else {
      this.log.error({ requestId: req.requestId, err: error instanceof Error ? error.stack : String(error) });
    }
    http.getResponse<Response>().status(status).json({ error: { code, message, details, requestId: req.requestId } });
  }
}
