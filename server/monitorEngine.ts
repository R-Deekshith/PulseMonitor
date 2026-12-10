import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import { getAppConfig } from './config.ts';
import { SsrfValidationError, validateMonitorUrl, type ValidateUrlOptions } from './ssrf.ts';

export type MonitorStatus = 'operational' | 'degraded' | 'down' | 'paused' | 'pending';

export type ErrorCategory =
  | 'ok'
  | 'http_error'
  | 'unexpected_status'
  | 'timeout'
  | 'dns_error'
  | 'tls_error'
  | 'connection_error'
  | 'ssrf_blocked'
  | 'redirect_limit'
  | 'response_too_large'
  | 'invalid_config';

export interface CheckRequest {
  url: string;
  method?: 'GET' | 'HEAD' | 'POST';
  expectedStatusCodes?: number[];
  customHeaders?: Record<string, string>;
  timeoutMs?: number;
}

export interface CheckResult {
  success: boolean;
  statusCode: number | null;
  responseTimeMs: number;
  errorCategory: ErrorCategory;
  errorMessage: string | null;
  checkedAt: string;
}

const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'connection',
  'content-length',
  'transfer-encoding',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);

export function sanitizeCustomHeaders(rawHeaders?: Record<string, string>): Record<string, string> {
  if (!rawHeaders || typeof rawHeaders !== 'object') return {};
  const clean: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (count >= 10) break;
    const normalizedKey = key.trim().toLowerCase();
    if (!normalizedKey || FORBIDDEN_HEADER_NAMES.has(normalizedKey)) continue;
    if (!/^[a-z0-9-]+$/i.test(key.trim())) continue;
    if (typeof value !== 'string') continue;
    clean[key.trim()] = value.replace(/[\r\n]/g, '').slice(0, 256);
    count++;
  }
  return clean;
}

function classifyNetworkError(err: unknown): { category: ErrorCategory; message: string } {
  const errorObj = err as NodeJS.ErrnoException | undefined;
  const code = errorObj?.code || '';
  const msg = errorObj?.message || 'Network request failed';

  if (err instanceof SsrfValidationError) {
    if (err.code === 'DNS_ERROR') {
      return { category: 'dns_error', message: err.message };
    }
    if (err.code === 'INVALID_URL' || err.code === 'INVALID_PROTOCOL' || err.code === 'INVALID_CREDENTIALS') {
      return { category: 'invalid_config', message: err.message };
    }
    return { category: 'ssrf_blocked', message: err.message };
  }

  if (code === 'ERR_TIMEOUT' || msg === 'REQUEST_TIMEOUT') {
    return { category: 'timeout', message: 'Endpoint timed out before responding.' };
  }

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return { category: 'dns_error', message: 'DNS lookup failed for target host.' };
  }

  if (
    code.startsWith('ERR_TLS') ||
    code.includes('CERT') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return { category: 'tls_error', message: `TLS handshake or certificate validation failed (${code || 'TLS_ERROR'}).` };
  }

  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return { category: 'connection_error', message: `Connection failed (${code}).` };
  }

  return { category: 'connection_error', message: msg.slice(0, 250) };
}

function performSinglePinnedRequest(
  targetUrl: URL,
  resolvedIp: string,
  family: 4 | 6,
  method: 'GET' | 'HEAD' | 'POST',
  headers: Record<string, string>,
  timeoutMs: number,
  maxResponseBytes: number,
): Promise<{ statusCode: number; location?: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;

    const reqOptions: https.RequestOptions = {
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port: targetUrl.port || (isHttps ? 443 : 80),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method,
      headers: {
        'User-Agent': 'StatusPulse-Monitor/1.0 (+https://statuspulse.dev)',
        Accept: '*/*',
        ...headers,
        Host: targetUrl.host,
      },
      // Pin the already-validated IP to prevent DNS rebinding
      lookup: (_hostname, _opts, cb) => {
        cb(null, resolvedIp, family);
      },
      servername: isHttps ? targetUrl.hostname : undefined,
      timeout: timeoutMs,
    };

    const req = transport.request(reqOptions, (res) => {
      let bytesRead = 0;
      const statusCode = res.statusCode ?? 0;
      const locationHeader = res.headers.location;
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;

      res.on('data', (chunk: Buffer) => {
        bytesRead += chunk.length;
        if (bytesRead > maxResponseBytes) {
          res.destroy();
          req.destroy(Object.assign(new Error('Response exceeded maximum size limit.'), { code: 'RESPONSE_TOO_LARGE' }));
        }
      });

      res.on('end', () => {
        resolve({ statusCode, location });
      });

      res.on('error', (err) => {
        reject(err);
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('REQUEST_TIMEOUT'), { code: 'ERR_TIMEOUT' }));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.end();
  });
}

export async function executeHttpCheck(
  input: CheckRequest,
  options: ValidateUrlOptions = {},
): Promise<CheckResult> {
  const config = getAppConfig();
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? config.monitorTimeoutMs, 1000), 30000);
  const method = input.method || 'GET';
  const expectedCodes =
    Array.isArray(input.expectedStatusCodes) && input.expectedStatusCodes.length > 0
      ? input.expectedStatusCodes
      : [200, 201, 202, 204, 301, 302];
  const headers = sanitizeCustomHeaders(input.customHeaders);

  const startedAt = performance.now();
  const checkedAt = new Date().toISOString();

  try {
    let currentUrl = input.url;
    let redirectsRemaining = config.maxRedirects;

    while (true) {
      const target = await validateMonitorUrl(currentUrl, options);
      const { statusCode, location } = await performSinglePinnedRequest(
        target.url,
        target.resolvedIp,
        target.family,
        method,
        headers,
        timeoutMs,
        config.maxResponseBytes,
      );

      // Handle redirects manually so each redirect hop is re-validated against SSRF
      if ([301, 302, 303, 307, 308].includes(statusCode) && location && !expectedCodes.includes(statusCode)) {
        if (redirectsRemaining <= 0) {
          const elapsed = Math.round(performance.now() - startedAt);
          return {
            success: false,
            statusCode,
            responseTimeMs: elapsed,
            errorCategory: 'redirect_limit',
            errorMessage: `Exceeded maximum of ${config.maxRedirects} redirects.`,
            checkedAt,
          };
        }
        redirectsRemaining--;
        currentUrl = new URL(location, target.url).toString();
        continue;
      }

      const elapsed = Math.round(performance.now() - startedAt);
      const isExpected = expectedCodes.includes(statusCode);
      if (isExpected) {
        return {
          success: true,
          statusCode,
          responseTimeMs: elapsed,
          errorCategory: 'ok',
          errorMessage: null,
          checkedAt,
        };
      }

      const category: ErrorCategory = statusCode >= 400 ? 'http_error' : 'unexpected_status';
      return {
        success: false,
        statusCode,
        responseTimeMs: elapsed,
        errorCategory: category,
        errorMessage: `Received HTTP ${statusCode}; expected ${expectedCodes.join(', ')}.`,
        checkedAt,
      };
    }
  } catch (err) {
    const elapsed = Math.round(performance.now() - startedAt);
    const errWithCode = err as NodeJS.ErrnoException;
    if (errWithCode?.code === 'RESPONSE_TOO_LARGE') {
      return {
        success: false,
        statusCode: null,
        responseTimeMs: elapsed,
        errorCategory: 'response_too_large',
        errorMessage: 'Response body exceeded 256 KB safety limit.',
        checkedAt,
      };
    }

    const classified = classifyNetworkError(err);
    return {
      success: false,
      statusCode: null,
      responseTimeMs: elapsed,
      errorCategory: classified.category,
      errorMessage: classified.message,
      checkedAt,
    };
  }
}

export interface MonitorHealthInput {
  status: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  failureThreshold: number;
  recoveryThreshold: number;
  hasActiveIncident: boolean;
}

export interface MonitorHealthTransition {
  nextStatus: MonitorStatus;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  incidentAction: 'none' | 'open' | 'resolve';
}

export function evaluateHealthTransition(
  current: MonitorHealthInput,
  checkSuccess: boolean,
): MonitorHealthTransition {
  if (current.status === 'paused') {
    return {
      nextStatus: 'paused',
      consecutiveFailures: current.consecutiveFailures,
      consecutiveSuccesses: current.consecutiveSuccesses,
      incidentAction: 'none',
    };
  }

  const failThreshold = Math.max(1, current.failureThreshold || 2);
  const recoverThreshold = Math.max(1, current.recoveryThreshold || 1);

  if (checkSuccess) {
    const nextSuccesses = current.consecutiveSuccesses + 1;
    if (current.hasActiveIncident && nextSuccesses >= recoverThreshold) {
      return {
        nextStatus: 'operational',
        consecutiveFailures: 0,
        consecutiveSuccesses: nextSuccesses,
        incidentAction: 'resolve',
      };
    }
    return {
      nextStatus: current.hasActiveIncident ? current.status : 'operational',
      consecutiveFailures: 0,
      consecutiveSuccesses: nextSuccesses,
      incidentAction: 'none',
    };
  }

  // Failed check
  const nextFailures = current.consecutiveFailures + 1;
  if (nextFailures >= failThreshold) {
    return {
      nextStatus: 'down',
      consecutiveFailures: nextFailures,
      consecutiveSuccesses: 0,
      incidentAction: current.hasActiveIncident ? 'none' : 'open',
    };
  }

  return {
    nextStatus: 'degraded',
    consecutiveFailures: nextFailures,
    consecutiveSuccesses: 0,
    incidentAction: 'none',
  };
}

export async function runBoundedBatch<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      try {
        const value = await worker(items[idx]);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
