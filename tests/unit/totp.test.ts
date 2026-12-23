import { describe, expect, it } from 'vitest';
import { codeAt, fromBase32, matchingStep, stepAt, toBase32 } from '../../apps/api/src/common/totp';

describe('Codes of the authenticator app', () => {
  const secret = Buffer.from('12345678901234567890');

  it('match the published examples of RFC 4226 and RFC 6238', () => {
    const rfc4226 = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expect(rfc4226.map((_code, i) => codeAt(secret, i))).toEqual(rfc4226);
    const rfc6238: Array<[number, string]> = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];
    for (const [seconds, code] of rfc6238) expect(codeAt(secret, stepAt(seconds * 1000))).toBe(code);
  });

  it('accept one step of difference and no more', () => {
    const now = 1_800_000_000_000;
    const at = (steps: number) => matchingStep(secret, codeAt(secret, stepAt(now) + steps), now);
    expect([-2, -1, 0, 1, 2].map((s) => at(s) !== undefined)).toEqual([false, true, true, true, false]);
  });

  it('write and read the secret as RFC 4648 says', () => {
    expect(toBase32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(fromBase32(toBase32(secret))).toEqual(secret);
  });
});
