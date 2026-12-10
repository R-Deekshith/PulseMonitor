import crypto from 'node:crypto';
import { getAppConfig } from './config.ts';
import { validateMonitorUrl, type ValidateUrlOptions } from './ssrf.ts';

export interface NotificationOutcome {
  status: 'sent' | 'failed' | 'skipped';
  attempts: number;
  errorMessage?: string;
}

export async function sendResendEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<NotificationOutcome> {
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

  const maxAttempts = 2;
  let lastError = 'Email delivery failed.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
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
        signal: AbortSignal.timeout(8000),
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

export async function sendWebhookNotification(
  params: {
    url: string;
    eventType: 'down' | 'recovery' | 'test';
    payload: Record<string, unknown>;
  },
  options: ValidateUrlOptions = {},
): Promise<NotificationOutcome> {
  const config = getAppConfig();
  try {
    await validateMonitorUrl(params.url, options);
  } catch (err) {
    return {
      status: 'failed',
      attempts: 1,
      errorMessage: err instanceof Error ? err.message : 'Webhook URL rejected by security policy.',
    };
  }

  const body = JSON.stringify({
    source: 'StatusPulse',
    event: params.eventType,
    timestamp: new Date().toISOString(),
    data: params.payload,
  });

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'StatusPulse-Webhook/1.0',
  };

  if (config.webhookSigningSecret) {
    const signature = crypto
      .createHmac('sha256', config.webhookSigningSecret)
      .update(body)
      .digest('hex');
    headers['X-StatusPulse-Signature'] = `sha256=${signature}`;
  }

  const maxAttempts = 3;
  let lastError = 'Webhook delivery failed.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(params.url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(7000),
      });

      if (response.ok) {
        return { status: 'sent', attempts: attempt };
      }

      lastError = `Webhook endpoint returned HTTP ${response.status}.`;
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        return { status: 'failed', attempts: attempt, errorMessage: lastError };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Network error delivering webhook.';
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }

  return { status: 'failed', attempts: maxAttempts, errorMessage: lastError.slice(0, 280) };
}
