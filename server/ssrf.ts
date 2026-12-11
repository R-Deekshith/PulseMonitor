import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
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
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return -1;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIpv4(ipInt: number): string {
  return [
    (ipInt >>> 24) & 0xff,
    (ipInt >>> 16) & 0xff,
    (ipInt >>> 8) & 0xff,
    ipInt & 0xff,
  ].join('.');
}

function inCidr4(ipInt: number, base: string, maskBits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt < 0 || ipInt < 0) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isPrivateOrReservedIpv4Int(ipInt: number): boolean {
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

/**
 * Expands a valid IPv6 literal (including :: compression and trailing IPv4 dotted-quad)
 * into eight 16-bit hextets, or returns null if malformed.
 */
function parseIpv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.trim().toLowerCase();
  if (!ip || ip.includes('%')) return null;

  // Convert trailing embedded IPv4 dotted-quad if present (e.g. ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon >= 0 && ip.slice(lastColon + 1).includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int < 0) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const dblSplit = ip.split('::');
  if (dblSplit.length > 2) return null;

  let leftParts: string[] = [];
  let rightParts: string[] = [];

  if (dblSplit.length === 2) {
    leftParts = dblSplit[0] ? dblSplit[0].split(':') : [];
    rightParts = dblSplit[1] ? dblSplit[1].split(':') : [];
    const missing = 8 - (leftParts.length + rightParts.length);
    if (missing < 1) return null;
    const expanded = [
      ...leftParts,
      ...Array.from({ length: missing }, () => '0'),
      ...rightParts,
    ];
    if (expanded.length !== 8) return null;
    const parsed = expanded.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : -1));
    return parsed.some((n) => n < 0 || n > 0xffff) ? null : parsed;
  }

  const parts = ip.split(':');
  if (parts.length !== 8) return null;
  const parsed = parts.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : -1));
  return parsed.some((n) => n < 0 || n > 0xffff) ? null : parsed;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Reject any IPv6 zone index (e.g. fe80::1%eth0) as link-local/internal
  if (ip.includes('%')) return true;

  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4Int(ipv4ToInt(ip));
  }

  if (net.isIPv6(ip)) {
    const hextets = parseIpv6Hextets(ip);
    if (!hextets) return true;

    const isAllZeroPrefix6 =
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0;

    // Unspecified ::/128 or Loopback ::1/128
    if (isAllZeroPrefix6 && hextets[5] === 0 && hextets[6] === 0 && (hextets[7] === 0 || hextets[7] === 1)) {
      return true;
    }

    // IPv4-mapped IPv6 ::ffff:0:0/96 (also catches hex forms like ::ffff:7f00:1)
    if (isAllZeroPrefix6 && hextets[5] === 0xffff) {
      const embeddedIpv4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
      return isPrivateOrReservedIpv4Int(embeddedIpv4);
    }

    // IPv4-compatible IPv6 ::/96 (excluding :: and ::1 already caught above)
    if (isAllZeroPrefix6 && hextets[5] === 0) {
      const embeddedIpv4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
      return isPrivateOrReservedIpv4Int(embeddedIpv4);
    }

    // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
      if (hextets[2] === 1) return true;
      if (hextets[2] === 0 && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0) {
        const embeddedIpv4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
        return isPrivateOrReservedIpv4Int(embeddedIpv4);
      }
    }

    // 6to4 2002::/16 — check embedded IPv4 in hextets[1..2]
    if (hextets[0] === 0x2002) {
      const embeddedIpv4 = ((hextets[1] << 16) | hextets[2]) >>> 0;
      if (isPrivateOrReservedIpv4Int(embeddedIpv4)) return true;
    }

    // Discard-only 100::/64
    if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
      return true;
    }

    // Documentation 2001:db8::/32
    if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
      return true;
    }

    // Unique Local Addresses fc00::/7
    if ((hextets[0] & 0xfe00) === 0xfc00) {
      return true;
    }

    // Link-local unicast fe80::/10
    if ((hextets[0] & 0xffc0) === 0xfe80) {
      return true;
    }

    // Deprecated site-local fec0::/10
    if ((hextets[0] & 0xffc0) === 0xfec0) {
      return true;
    }

    // Multicast ff00::/8
    if ((hextets[0] & 0xff00) === 0xff00) {
      return true;
    }

    return false;
  }

  return true;
}

function isLoopbackIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (net.isIPv4(ip)) {
    return inCidr4(ipv4ToInt(ip), '127.0.0.0', 8);
  }
  if (net.isIPv6(ip)) {
    const hextets = parseIpv6Hextets(ip);
    if (!hextets) return false;
    const isAllZeroPrefix6 =
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0;
    if (isAllZeroPrefix6 && hextets[5] === 0 && hextets[6] === 0 && hextets[7] === 1) {
      return true;
    }
    if (isAllZeroPrefix6 && hextets[5] === 0xffff) {
      const embeddedIpv4 = ((hextets[6] << 16) | hextets[7]) >>> 0;
      return inCidr4(embeddedIpv4, '127.0.0.0', 8);
    }
  }
  return false;
}

export interface DnsLookupRecord {
  address: string;
  family: number;
}

export interface ValidatedUrlTarget {
  url: URL;
  resolvedIp: string;
  family: 4 | 6;
}

export interface ValidateUrlOptions {
  allowLoopbackInTest?: boolean;
  lookupFn?: (hostname: string) => Promise<DnsLookupRecord[]>;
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

  const isLocalHostName = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (
    (BLOCKED_HOSTNAMES.has(hostname) && !(options.allowLoopbackInTest && isLocalHostName)) ||
    (hostname.endsWith('.localhost') && !options.allowLoopbackInTest) ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new SsrfValidationError('Target hostname is blocked by network security policy.', 'SSRF_BLOCKED');
  }

  if (!options.allowLoopbackInTest && !ALLOWED_PORTS.has(parsed.port)) {
    throw new SsrfValidationError(`Port ${parsed.port} is not allowed for HTTP monitoring.`, 'PORT_BLOCKED');
  }

  // If hostname is already an IP literal
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname) && !(options.allowLoopbackInTest && isLoopbackIp(hostname))) {
      throw new SsrfValidationError('Private or reserved IP addresses are not permitted.', 'SSRF_BLOCKED');
    }
    return {
      url: parsed,
      resolvedIp: hostname,
      family: net.isIPv6(hostname) ? 6 : 4,
    };
  }

  // Resolve DNS records and verify ALL returned addresses
  let records: DnsLookupRecord[];
  try {
    records = options.lookupFn
      ? await options.lookupFn(hostname)
      : await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new SsrfValidationError(`DNS resolution failed for ${hostname}.`, 'DNS_ERROR');
  }

  if (!records || records.length === 0) {
    throw new SsrfValidationError(`No DNS records found for ${hostname}.`, 'DNS_ERROR');
  }

  for (const record of records) {
    if (!net.isIP(record.address)) {
      throw new SsrfValidationError(`DNS returned an invalid IP address for ${hostname}.`, 'DNS_ERROR');
    }
    if (
      isPrivateOrReservedIp(record.address) &&
      !(options.allowLoopbackInTest && isLoopbackIp(record.address))
    ) {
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
    family: chosen.family === 6 || net.isIPv6(chosen.address) ? 6 : 4,
  };
}

export interface PinnedHttpRequestOptions {
  targetUrl: URL;
  resolvedIp: string;
  family: 4 | 6;
  method: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface PinnedHttpResponse {
  statusCode: number;
  location?: string;
  bodyText: string;
}

/**
 * Executes a single HTTP/HTTPS request pinned directly to the already-validated IP address.
 * Automatic redirects are disabled, TLS SNI + certificate hostname validation use the original hostname,
 * Host header is preserved, total connection/response deadline is enforced, and response body bytes are capped.
 */
export function executePinnedHttpRequest(params: PinnedHttpRequestOptions): Promise<PinnedHttpResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = params.targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const rawHostname = params.targetUrl.hostname.replace(/^\[|\]$/g, '');

    const requestHeaders: Record<string, string> = {
      Accept: '*/*',
      ...(params.headers || {}),
      Host: params.targetUrl.host,
    };

    if (params.body !== undefined) {
      requestHeaders['Content-Length'] = String(Buffer.byteLength(params.body, 'utf8'));
    }

    let settled = false;
    const finishResolve = (res: PinnedHttpResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve(res);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      reject(err);
    };

    const reqOptions: https.RequestOptions = {
      protocol: params.targetUrl.protocol,
      hostname: rawHostname,
      port: params.targetUrl.port || (isHttps ? 443 : 80),
      path: `${params.targetUrl.pathname}${params.targetUrl.search}`,
      method: params.method,
      headers: requestHeaders,
      // Bypass globalAgent pooling and proxy env vars so every connection uses the pinned IP directly
      agent: false,
      // Pin the already-validated IP directly to prevent DNS rebinding between validation and connect
      lookup: (_hostname, opts, cb) => {
        if (typeof opts === 'object' && opts !== null && opts.all) {
          (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(null, [
            { address: params.resolvedIp, family: params.family },
          ]);
          return;
        }
        (cb as (err: null, address: string, family: number) => void)(null, params.resolvedIp, params.family);
      },
      servername: isHttps && !net.isIP(rawHostname) ? rawHostname : undefined,
      timeout: params.timeoutMs,
    };

    const req = transport.request(reqOptions, (res) => {
      let bytesRead = 0;
      const chunks: Buffer[] = [];
      const statusCode = res.statusCode ?? 0;
      const locationHeader = res.headers.location;
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;

      res.on('data', (chunk: Buffer) => {
        bytesRead += chunk.length;
        if (bytesRead > params.maxResponseBytes) {
          res.destroy();
          const err = Object.assign(new Error('Response exceeded maximum size limit.'), {
            code: 'RESPONSE_TOO_LARGE',
          });
          req.destroy(err);
          finishReject(err);
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        finishResolve({
          statusCode,
          location,
          bodyText: Buffer.concat(chunks).toString('utf8'),
        });
      });

      res.on('error', (err) => {
        finishReject(err);
      });
    });

    const deadlineTimer = setTimeout(() => {
      const err = Object.assign(new Error('REQUEST_TIMEOUT'), { code: 'ERR_TIMEOUT' });
      req.destroy(err);
      finishReject(err);
    }, params.timeoutMs);
    deadlineTimer.unref?.();

    req.on('timeout', () => {
      const err = Object.assign(new Error('REQUEST_TIMEOUT'), { code: 'ERR_TIMEOUT' });
      req.destroy(err);
      finishReject(err);
    });

    req.on('error', (err) => {
      finishReject(err);
    });

    if (params.body !== undefined) {
      req.write(params.body, 'utf8');
    }
    req.end();
  });
}

// Re-export intToIpv4 in case helpers need formatting (keeps compiler clean if unused)
export { intToIpv4 };
