import crypto from 'node:crypto';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { redactString, type StructuredErrorResponse } from '@dainas/shared-types';

@Catch()
export class StructuredExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(StructuredExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestIdHeader = req.headers['x-request-id'];
    const requestId =
      typeof requestIdHeader === 'string' && requestIdHeader.trim()
        ? requestIdHeader
        : `req_${crypto.randomUUID().slice(0, 12)}`;

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred.';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof ZodError) {
      statusCode = HttpStatus.BAD_REQUEST;
      code = 'VALIDATION_ERROR';
      message = exception.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const resp = exception.getResponse();
      if (typeof resp === 'string') {
        message = redactString(resp);
        code = `HTTP_${statusCode}`;
      } else if (typeof resp === 'object' && resp !== null) {
        const obj = resp as Record<string, unknown>;
        code = typeof obj['code'] === 'string' ? obj['code'] : `HTTP_${statusCode}`;
        message =
          typeof obj['message'] === 'string'
            ? redactString(obj['message'])
            : Array.isArray(obj['message'])
              ? redactString(obj['message'].join('; '))
              : exception.message;
        details = obj['details'] as Record<string, unknown> | undefined;
      }
    } else if ((exception as { code?: unknown } | null)?.code === '40P01') {
      statusCode = HttpStatus.SERVICE_UNAVAILABLE;
      code = 'BUSY';
      message = 'Two changes got in the way of each other. Try again.';
    } else if ((exception as { code?: unknown } | null)?.code === '23503') {
      statusCode = HttpStatus.CONFLICT;
      code = 'CHANGED_MEANWHILE';
      message = 'Something that this needs was removed a moment ago. Reload the page.';
    } else {
      // The client gets only the request ID; the cause goes to the log.
      this.logger.error(
        `${requestId}: ${redactString(exception instanceof Error ? exception.message : 'Unknown error')}`
      );
    }

    const payload: StructuredErrorResponse = {
      code,
      message,
      statusCode,
      requestId,
      timestamp: new Date().toISOString(),
      ...(details ? { details } : {})
    };

    if (res.headersSent) {
      res.destroy(); // A download broke off half way: do not pretend it is complete
      return;
    }
    res.status(statusCode).json(payload);
  }
}
