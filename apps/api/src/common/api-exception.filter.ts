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
import { ProviderNetworkError } from '@dainas/nextcloud-provider';
import { redactSensitiveData, redactString, type StructuredErrorResponse } from '@dainas/shared-types';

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

    if (exception instanceof ProviderNetworkError) {
      statusCode = exception.statusCode;
      code = exception.code;
      message = redactString(exception.message);
      if (exception.upstreamStatus) {
        details = { upstreamStatus: exception.upstreamStatus };
      }
    } else if (exception instanceof ZodError) {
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
      }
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
      ...(details ? { details: redactSensitiveData(details) } : {})
    };

    res.status(statusCode).json(payload);
  }
}
