import { ConsoleLogger } from '@nestjs/common';
import { redactString } from '@dainas/shared-types';

export class RedactingLogger extends ConsoleLogger {
  override log(message: unknown, context?: string): void {
    super.log(this.safe(message), context);
  }

  override error(message: unknown, stack?: string, context?: string): void {
    super.error(this.safe(message), stack ? redactString(stack) : undefined, context);
  }

  override warn(message: unknown, context?: string): void {
    super.warn(this.safe(message), context);
  }

  private safe(message: unknown): string {
    if (typeof message === 'string') {
      return redactString(message);
    }
    try {
      return redactString(JSON.stringify(message));
    } catch {
      return '[Unserializable Log Message]';
    }
  }
}
