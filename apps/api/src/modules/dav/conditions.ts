import { HttpStatus } from '@nestjs/common';
import { fail } from '../../common/errors';

/** One list of the header `If`: all of its conditions have to hold, for the named address or for that of the request. */
export interface ConditionList {
  address: string | null;
  conditions: Array<{ not: boolean; token?: string; etag?: string }>;
}

/** RFC 4918, 10.4. */
export function parseIf(header: string): ConditionList[] {
  const bad = (): never => fail(HttpStatus.BAD_REQUEST, 'BAD_IF', 'The header "If" cannot be read.');
  const lists: ConditionList[] = [];
  let rest = header.trim();
  let address: string | null = null;
  const take = (pattern: RegExp): string | null => {
    const m = pattern.exec(rest);
    if (!m) return null;
    rest = rest.slice(m[0].length).trimStart();
    return m[1] ?? '';
  };
  while (rest) {
    const named = take(/^<([^>]*)>/);
    if (named !== null) address = named;
    if (take(/^(\()/) === null) return bad();
    const conditions: ConditionList['conditions'] = [];
    while (take(/^(\))/) === null) {
      const not = take(/^(not)(?=[\s<[])/i) !== null;
      const token = take(/^<([^>]*)>/);
      const etag = token === null ? take(/^\[((?:W\/)?"[^"]*")\]/) : null;
      if (token === null && etag === null) return bad();
      conditions.push({ not, ...(token !== null ? { token } : { etag: etag! }) });
    }
    if (!conditions.length) return bad();
    lists.push({ address, conditions });
  }
  return lists.length ? lists : bad();
}

/** `Second-600`, `Infinite`, or several of them in the order of preference. */
export function parseTimeout(header: string | undefined, most: number): number {
  const m = /^\s*(?:Second-(\d{1,10})|Infinite)/i.exec(header ?? '');
  return m?.[1] ? Math.max(1, Math.min(Number(m[1]), most)) : most;
}
