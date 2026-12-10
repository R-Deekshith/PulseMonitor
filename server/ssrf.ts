import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfValidationError extends Error {
  public readonly code: string;
  constructor(message: string, code = 'SSRF_BLOCKED') {
    super(message);
    this.name = 'SsrfValidationError';
    this.code = code;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

const ALLOWED_PORTS = new Set(['', '80', '443', '8080', '8443']);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return -1;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ipInt: number, base: string, maskBits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt < 0 || ipInt < 0) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
  }

  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt < 0) return true;
    return (
      inCidr4(ipInt, '0.0.0.0', 8) ||       // Current network
      inCidr4(ipInt, '10.0.0.0', 8) ||      // Private RFC1918
      inCidr4(ipInt, '100.64.0.0', 10) ||   // CGNAT RFC6598
      inCidr4(ipInt, '127.0.0.0', 8) ||     // Loopback
      inCidr4(ipInt, '169.254.0.0', 16) ||  // Link-local / Cloud metadata
      inCidr4(ipInt, '172.16.0.0', 12) ||   // Private RFC1918
      inCidr4(ipInt, '192.0.0.0', 24) ||    // IETF protocol assignments
      inCidr4(ipInt, '192.0.2.0', 24) ||    // TEST-NET-1
      inCidr4(ipInt, '192.168.0.0', 16) ||  // Private RFC1918
      inCidr4(ipInt, '198.18.0.0', 15) ||   // Benchmarking
      inCidr4(ipInt, '198.51.100.0', 24) || // TEST-NET-2
      inCidr4(ipInt, '203.0.113.0', 24) ||  // TEST-NET-3
      inCidr4(ipInt, '224.0.0.0', 4) ||     // Multicast
      inCidr4(ipInt, '240.0.0.0', 4)        // Reserved
    );
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true; // Unspecified / loopback
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (ip.startsWith('ff')) return true; // Multicast
    if (ip.startsWith('2001:db8:')) return true; // Documentation
    return false;
  }

  return true;
}

export interface ValidatedUrlTarget {
  url: URL;
  resolvedIp: string;
  family: 4 | 6;
}

export interface ValidateUrlOptions {
  allowLoopbackInTest?: boolean;
}

export async function validateMonitorUrl(
  rawUrl: string,
  options: ValidateUrlOptions = {},
): Promise<ValidatedUrlTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfValidationError('Invalid URL format.', 'INVALID_URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfValidationError('Only http and https protocols are allowed.', 'INVALID_PROTOCOL');
  }

  if (parsed.username || parsed.password) {
    throw new SsrfValidationError('URLs with embedded credentials are not permitted.', 'INVALID_CREDENTIALS');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new SsrfValidationError('URL must include a hostname.', 'INVALID_HOST');
  }

  if (!options.allowLoopbackInTest) {
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new SsrfValidationError('Target hostname is blocked by network security policy.', 'SSRF_BLOCKED');
    }

    if (!ALLOWED_PORTS.has(parsed.port)) {
      throw new SsrfValidationError(`Port ${parsed.port} is not allowed for HTTP monitoring.`, 'PORT_BLOCKED');
    }
  }

  // If hostname is already an IP literal
  if (net.isIP(hostname)) {
    if (!options.allowLoopbackInTest && isPrivateOrReservedIp(hostname)) {
      throw new SsrfValidationError('Private or reserved IP addresses are not permitted.', 'SSRF_BLOCKED');
    }
    return {
      url: parsed,
      resolvedIp: hostname,
      family: net.isIPv6(hostname) ? 6 : 4,
    };
  }

  // Resolve DNS records and verify ALL returned addresses
  let records: { address: string; family: number }[];
  try {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfValidationError(`DNS resolution failed for ${hostname}.`, 'DNS_ERROR');
  }

  if (!records || records.length === 0) {
    throw new SsrfValidationError(`No DNS records found for ${hostname}.`, 'DNS_ERROR');
  }

  for (const record of records) {
    if (!options.allowLoopbackInTest && isPrivateOrReservedIp(record.address)) {
      throw new SsrfValidationError(
        `Resolved IP address (${record.address}) is private or reserved.`,
        'SSRF_BLOCKED',
      );
    }
  }

  const chosen = records[0];
  return {
    url: parsed,
    resolvedIp: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}
