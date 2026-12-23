import { Injectable, type PipeTransform } from '@nestjs/common';

/** PostgreSQL accepts IDs in capitals too, but they would not equal the ones it returns. */
@Injectable()
export class IdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    return String(value).toLowerCase();
  }
}
