import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Rules for every address that a person or a file makes this server call: mail servers, backup
 * targets, webhooks, link previews, AI providers.
 */
export interface OutgoingPolicy {
  /**
   * Host names or IP addresses that an administrator allowed although they lie in the private
   * network. Only these exact hosts, never a whole range. They may also use plain HTTP.
   */
  allowedPrivateHosts?: readonly string[];
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export type OutgoingErrorCode =
  | 'INVALID_URL'
  | 'ADDRESS_BLOCKED'
  | 'TLS_VERIFICATION_FAILED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RESPONSE_TOO_LARGE'
  | 'REDIRECT_BLOCKED';

export class OutgoingRequestError extends Error {
  constructor(
    public readonly code: OutgoingErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'OutgoingRequestError';
  }
}

export interface DnsAddressRecord {
  address: string;
  family: 4 | 6;
}

export type LookupAllFn = (hostname: string) => Promise<DnsAddressRecord[]>;

const defaultLookupAll: LookupAllFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4
  }));
};

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
    throw new OutgoingRequestError('ADDRESS_BLOCKED', `Invalid IPv4 address: ${ip}`);
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, base: string, maskBits: number): boolean {
  const baseInt = ipv4ToInt(base);
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function expandIpv6Words(ip: string): number[] | null {
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = ipv4ToInt(tok);
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        const val = Number.parseInt(tok, 16);
        if (Number.isNaN(val) || val < 0 || val > 0xffff) return null;
        out.push(val);
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const words = parseSide(halves[0]!);
    return words && words.length === 8 ? words : null;
  }

  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  if (!left || !right || left.length + right.length >= 8) return null;
  const missing = 8 - left.length - right.length;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

export type IpClassification = 'public' | 'private_lan' | 'blocked';

export function classifyIpAddress(rawIp: string): IpClassification {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = ip.indexOf('%');
  const cleanIp = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;

  if (net.isIPv4(cleanIp)) {
    const n = ipv4ToInt(cleanIp);
    // Unspecified, link-local/metadata, CGNAT, benchmark, IETF protocol/TEST-NET, multicast, reserved
    if (
      inCidr4(n, '0.0.0.0', 8) ||
      inCidr4(n, '100.64.0.0', 10) ||
      inCidr4(n, '169.254.0.0', 16) ||
      inCidr4(n, '192.0.0.0', 24) ||
      inCidr4(n, '192.0.2.0', 24) ||
      inCidr4(n, '198.18.0.0', 15) ||
      inCidr4(n, '198.51.100.0', 24) ||
      inCidr4(n, '203.0.113.0', 24) ||
      inCidr4(n, '224.0.0.0', 4) ||
      inCidr4(n, '240.0.0.0', 4)
    ) {
      return 'blocked';
    }
    if (
      inCidr4(n, '127.0.0.0', 8) ||
      inCidr4(n, '10.0.0.0', 8) ||
      inCidr4(n, '172.16.0.0', 12) ||
      inCidr4(n, '192.168.0.0', 16)
    ) {
      return 'private_lan';
    }
    return 'public';
  }

  if (net.isIPv6(cleanIp)) {
    const words = expandIpv6Words(cleanIp);
    if (!words) return 'blocked';

    const allZeroTop5 = words.slice(0, 5).every((w) => w === 0);
    // :: (unspecified) and ::1 (loopback)
    if (allZeroTop5 && words[5] === 0 && words[6] === 0) {
      if (words[7] === 0) return 'blocked';
      if (words[7] === 1) return 'private_lan';
    }

    // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), and IPv4-translated (::ffff:0:0:0/96)
    const isMappedOrCompat = allZeroTop5 && (words[5] === 0xffff || words[5] === 0);
    const isIpv4Translated =
      words.slice(0, 4).every((w) => w === 0) && words[4] === 0xffff && words[5] === 0;
    if (isMappedOrCompat || isIpv4Translated) {
      const hi = words[6]!;
      const lo = words[7]!;
      const embeddedV4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return classifyIpAddress(embeddedV4);
    }

    const w0 = words[0]!;
    const w1 = words[1]!;

    // Link-local fe80::/10 (fe80..febf), deprecated site-local fec0::/10, multicast ff00::/8
    if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0 || (w0 & 0xff00) === 0xff00) {
      return 'blocked';
    }

    // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48), 6to4 (2002::/16), Teredo (2001::/32), Documentation (2001:db8::/32), Discard (100::/64)
    if (
      (w0 === 0x0064 && w1 === 0xff9b) ||
      w0 === 0x2002 ||
      (w0 === 0x2001 && (w1 === 0x0000 || w1 === 0x0db8)) ||
      (w0 === 0x0100 && w1 === 0 && words[2] === 0 && words[3] === 0)
    ) {
      return 'blocked';
    }

    // Unique local IPv6 fc00::/7
    if ((w0 & 0xfe00) === 0xfc00) {
      return 'private_lan';
    }

    return 'public';
  }

  return 'blocked';
}

const cleanHost = (host: string) => host.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

function isAllowedPrivateHost(host: string, policy: OutgoingPolicy): boolean {
  return (policy.allowedPrivateHosts ?? []).some((allowed) => cleanHost(allowed) === cleanHost(host));
}

/** Checks one resolved address of a host. Metadata and other special ranges are never allowed. */
export function assertAddressAllowed(host: string, ip: string, policy: OutgoingPolicy): void {
  const kind = classifyIpAddress(ip);
  if (kind === 'blocked') {
    throw new OutgoingRequestError('ADDRESS_BLOCKED', 'This address is in a range that the server never calls.');
  }
  if (kind === 'private_lan' && !isAllowedPrivateHost(host, policy)) {
    throw new OutgoingRequestError(
      'ADDRESS_BLOCKED',
      'This address is inside your own network. An administrator has to allow it first.'
    );
  }
}

export async function resolveHost(
  host: string,
  policy: OutgoingPolicy,
  lookupAll: LookupAllFn = defaultLookupAll
): Promise<DnsAddressRecord[]> {
  const name = cleanHost(host);
  if (name === 'metadata' || name.endsWith('.internal')) {
    throw new OutgoingRequestError('ADDRESS_BLOCKED', 'Internal host names are blocked.');
  }
  const family = net.isIP(name);
  let records: DnsAddressRecord[];
  if (family) {
    records = [{ address: name, family: family === 6 ? 6 : 4 }];
  } else {
    records = await lookupAll(name).catch(() => []);
    if (!records.length) throw new OutgoingRequestError('NETWORK_ERROR', `The host name "${name}" was not found.`);
  }
  // One bad address is enough: otherwise the caller could be sent to it on the second try.
  for (const { address } of records) assertAddressAllowed(name, address, policy);
  return records;
}

export async function checkUrl(
  rawUrl: string,
  policy: OutgoingPolicy,
  lookupAll: LookupAllFn = defaultLookupAll
): Promise<URL> {
  const trimmed = rawUrl.trim();
  let url: URL;
  try {
    url = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new OutgoingRequestError('INVALID_URL', 'Enter a valid address, for example https://example.com.');
  }
  if (url.username || url.password) {
    throw new OutgoingRequestError('INVALID_URL', 'The address must not contain a name or password.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new OutgoingRequestError('ADDRESS_BLOCKED', 'Only HTTPS addresses are allowed.');
  }
  await resolveHost(url.hostname, policy, lookupAll);
  if (url.protocol === 'http:' && !isAllowedPrivateHost(url.hostname, policy)) {
    throw new OutgoingRequestError('ADDRESS_BLOCKED', 'Plain HTTP is allowed only for hosts in your own network.');
  }
  return url;
}
