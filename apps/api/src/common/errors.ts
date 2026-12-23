import { HttpException, HttpStatus } from '@nestjs/common';

export function fail(status: HttpStatus, code: string, message: string, details?: Record<string, unknown>): never {
  throw new HttpException({ code, message, ...(details ? { details } : {}) }, status);
}
export function notFound(message = 'This item does not exist.'): never {
  fail(HttpStatus.NOT_FOUND, 'NOT_FOUND', message);
}
export function conflict(code: string, message: string, details?: Record<string, unknown>): never {
  fail(HttpStatus.CONFLICT, code, message, details);
}
