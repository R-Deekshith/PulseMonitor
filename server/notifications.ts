import crypto from 'node:crypto';
import { getAppConfig } from './config.ts';
import {
  executePinnedHttpRequest,
  SsrfValidationError,
  validateMonitorUrl,
  type ValidateUrlOptions,
} from './ssrf.ts';

export interface NotificationOutcome {
  status: 'sent' | 'failed' | 'skipped';
  attempts: number;
  errorMessage?: string;
}

export interface SendEmailOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface SendWebhookOptions extends ValidateUrlOptions {
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
  retryDelayMs?: number;
}

function isValidSenderAddress(sender: string): boolean {
  const trimmed = sender.trim();
  if (!trimmed) return false;
  // Accept either plain email (alerts@domain.com) or display format (PulseMonitor <alerts@domain.com>)
  const angleMatch = trimmed.match(/<([^<>]+)>$/);
  const addr = angleMatch ? angleMatch[1].trim() : trimmed;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr);
}

export async function sendResendEmail(
  params: {
    to: string;
    subject: string;
    html: string;
    text: string;
  },
  options: SendEmailOptions = {},
): Promise<NotificationOutcome> {
  const config = getAppConfig();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(params.to.trim())) {
    return { status: 'failed', attempts: 1, errorMessage: 'Invalid recipient email address.' };
  }

  if (!config.resendApiKey || !config.emailFrom) {
    return {
      status: 'skipped',
      attempts: 0,
      errorMessage: 'RESEND_API_KEY or EMAIL_FROM is not configured on the server.',
    };
  }

  if (!isValidSenderAddress(config.emailFrom)) {
    return {
      status: 'failed',
      attempts: 0,
      errorMessage: 'EMAIL_FROM is not formatted as a valid sender email address.',
    };
  }

  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 8000, 500), 15000);
  const maxAttempts = 2;
  let lastError = 'Email delivery failed.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: config.emailFrom,
          to: [params.to.trim()],
          subject: params.subject,
          html: params.html,
          text: params.text,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.ok) {
        return { status: 'sent', attempts: attempt };
      }

      const bodyText = await response.text().catch(() => '');
      lastError = `Resend API returned HTTP ${response.status}: ${bodyText.slice(0, 160)}`;
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        return { status: 'failed', attempts: attempt, errorMessage: lastError };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error sending email';
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }

  return { status: 'failed', attempts: maxAttempts, errorMessage: lastError.slice(0, 280) };
}

class NonRetryableWebhookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableWebhookError';
  }
}

export async function sendWebhookNotification(
  params: {
    url: string;
    eventType: 'down' | 'recovery' | 'test';
    payload: Record<string, unknown>;
  },
  options: SendWebhookOptions = {},
): Promise<NotificationOutcome> {
  const config = getAppConfig();
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 7000, 250), 20000);
  const maxResponseBytes = Math.min(Math.max(options.maxResponseBytes ?? 65536, 1024), config.maxResponseBytes);
  const maxRedirects = Math.min(Math.max(options.maxRedirects ?? config.maxRedirects, 0), 5);
  const retryDelayBaseMs = options.retryDelayMs ?? 500;

  const body = JSON.stringify({
    source: 'PulseMonitor',
    event: params.eventType,
    timestamp: new Date().toISOString(),
    data: params.payload,
  });

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'PulseMonitor-Webhook/1.0',
  };

  if (config.webhookSigningSecret) {
    const signature = crypto
      .createHmac('sha256', config.webhookSigningSecret)
      .update(body)
      .digest('hex');
    baseHeaders['X-StatusPulse-Signature'] = `sha256=${signature}`;
    // Keep the legacy header for existing webhook consumers while exposing the new brand.
    baseHeaders['X-PulseMonitor-Signature'] = `sha256=${signature}`;
  }

  const maxAttempts = 3;
  let lastError = 'Webhook delivery failed.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      let currentUrl = params.url;
      let currentMethod: 'POST' | 'GET' = 'POST';
      let currentBody: string | undefined = body;
      let currentHeaders: Record<string, string> = { ...baseHeaders };
      let redirectsRemaining = maxRedirects;

      while (true) {
        // Re-resolve and validate DNS on every attempt AND every redirect hop
        const target = await validateMonitorUrl(currentUrl, options);

        const response = await executePinnedHttpRequest({
          targetUrl: target.url,
          resolvedIp: target.resolvedIp,
          family: target.family,
          method: currentMethod,
          headers: currentHeaders,
          body: currentBody,
          timeoutMs,
          maxResponseBytes,
        });

        // Handle redirects manually so each hop is validated & pinned against SSRF
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          if (!response.location) {
            throw new NonRetryableWebhookError(
              `Webhook endpoint returned HTTP ${response.statusCode} without a Location header.`,
            );
          }
          if (redirectsRemaining <= 0) {
            throw new NonRetryableWebhookError(`Exceeded maximum of ${maxRedirects} webhook redirects.`);
          }

          let nextUrl: string;
          try {
            nextUrl = new URL(response.location, target.url).toString();
          } catch {
            throw new NonRetryableWebhookError('Webhook redirect contained an invalid Location URL.');
          }

          // Validate destination before changing state or continuing loop
          await validateMonitorUrl(nextUrl, options);
          redirectsRemaining--;
          currentUrl = nextUrl;

          // Follow RFC semantics: 301/302/303 downgrade POST -> GET without body; 307/308 preserve POST + body
          if (response.statusCode === 301 || response.statusCode === 302 || response.statusCode === 303) {
            currentMethod = 'GET';
            currentBody = undefined;
            const nextHeaders = { ...currentHeaders };
            delete nextHeaders['Content-Type'];
            delete nextHeaders['X-StatusPulse-Signature'];
            delete nextHeaders['X-PulseMonitor-Signature'];
            currentHeaders = nextHeaders;
          }
          continue;
        }

        if (response.statusCode >= 200 && response.statusCode < 300) {
          return { status: 'sent', attempts: attempt };
        }

        lastError = `Webhook endpoint returned HTTP ${response.statusCode}.`;
        if (response.statusCode >= 400 && response.statusCode < 500 && response.statusCode !== 429) {
          return { status: 'failed', attempts: attempt, errorMessage: lastError };
        }
        break; // retry 5xx / 429
      }
    } catch (err) {
      if (err instanceof SsrfValidationError || err instanceof NonRetryableWebhookError) {
        return {
          status: 'failed',
          attempts: attempt,
          errorMessage: err.message.slice(0, 280),
        };
      }
      const errWithCode = err as NodeJS.ErrnoException | undefined;
      if (errWithCode?.code === 'RESPONSE_TOO_LARGE') {
        return {
          status: 'failed',
          attempts: attempt,
          errorMessage: 'Webhook response body exceeded safety size limit.',
        };
      }
      if (errWithCode?.code === 'ERR_TIMEOUT') {
        lastError = 'Webhook endpoint timed out before responding.';
      } else {
        lastError = err instanceof Error ? err.message : 'Network error delivering webhook.';
      }
    }

    if (attempt < maxAttempts && retryDelayBaseMs > 0) {
      await new Promise((r) => setTimeout(r, retryDelayBaseMs * attempt));
    }
  }

  return { status: 'failed', attempts: maxAttempts, errorMessage: lastError.slice(0, 280) };
}
