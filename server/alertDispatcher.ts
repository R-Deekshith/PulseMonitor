import crypto from 'node:crypto';
import { getAppConfig } from './config.ts';
import type { PulseMonitorStore, SubscriberDeliveryRecord } from './db/types.ts';
import { runBoundedBatch } from './monitorEngine.ts';
import { sendResendEmail, sendWebhookNotification, type SendEmailOptions } from './notifications.ts';
import type { ValidateUrlOptions } from './ssrf.ts';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function generateSubscriberToken(): { rawToken: string; tokenHash: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSubscriberToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashSubscriberToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

export function resolvePublicAppBaseUrl(requestOriginOrHost?: string | null): string {
  const config = getAppConfig();
  const candidates = [config.frontendUrl, config.appUrl, requestOriginOrHost];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    try {
      const parsed = new URL(candidate.trim());
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) return parsed.origin;
    } catch {
      // Ignore malformed or non-HTTP origins and try the next configured source.
    }
  }
  return `http://localhost:${config.port}`;
}

export interface DispatchChannelPayload {
  id: string | null;
  type: 'email' | 'webhook';
  target: string;
}

export interface AlertDispatchOptions extends ValidateUrlOptions {
  emailOptions?: SendEmailOptions;
  publicBaseUrl?: string;
}

export async function dispatchChannelNotification(
  params: {
    ownerId: string;
    incidentId: string | null;
    eventType: 'down' | 'recovery' | 'test';
    monitorName: string;
    monitorUrl: string;
    reason: string;
    durationSeconds?: number | null;
    channel: DispatchChannelPayload;
  },
  store: PulseMonitorStore,
  urlOpts: AlertDispatchOptions = {},
) {
  const safeName = String(params.monitorName || 'Monitored Service').slice(0, 120);
  const safeUrl = String(params.monitorUrl || '').slice(0, 500);
  const safeReason = String(params.reason || 'Status check change detected').slice(0, 300);

  let outcome;
  if (params.channel.type === 'email') {
    const subjectPrefix =
      params.eventType === 'down'
        ? `[PulseMonitor Alert] ${safeName} is DOWN`
        : params.eventType === 'recovery'
          ? `[PulseMonitor Recovered] ${safeName} is UP`
          : `[PulseMonitor Test] Notification test for ${safeName}`;

    const durationNote =
      params.eventType === 'recovery' && typeof params.durationSeconds === 'number'
        ? `<p><strong>Outage duration:</strong> ${Math.max(0, Math.round(params.durationSeconds))} seconds</p>`
        : '';

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px;">
        <h2 style="margin: 0 0 12px 0; font-size: 18px;">${escapeHtml(subjectPrefix)}</h2>
        <p style="margin: 0 0 8px 0;"><strong>Monitor:</strong> ${escapeHtml(safeName)}</p>
        <p style="margin: 0 0 8px 0;"><strong>Endpoint:</strong> ${escapeHtml(safeUrl)}</p>
        <p style="margin: 0 0 8px 0;"><strong>Details:</strong> ${escapeHtml(safeReason)}</p>
        ${durationNote}
        <p style="margin: 16px 0 0 0; font-size: 12px; color: #64748b;">Sent by PulseMonitor Monitoring</p>
      </div>
    `;
    const text = `${subjectPrefix}\nMonitor: ${safeName}\nEndpoint: ${safeUrl}\nDetails: ${safeReason}`;
    outcome = await sendResendEmail(
      {
        to: params.channel.target,
        subject: subjectPrefix,
        html,
        text,
      },
      urlOpts.emailOptions,
    );
  } else {
    outcome = await sendWebhookNotification(
      {
        url: params.channel.target,
        eventType: params.eventType,
        payload: {
          monitorName: safeName,
          monitorUrl: safeUrl,
          reason: safeReason,
          durationSeconds: params.durationSeconds ?? null,
        },
      },
      urlOpts,
    );
  }

  return store.recordNotificationDelivery(params.ownerId, {
    incidentId: params.incidentId,
    channelId: params.channel.id,
    channelType: params.channel.type,
    eventType: params.eventType,
    status: outcome.status,
    attempts: outcome.attempts,
    errorMessage: outcome.errorMessage,
  });
}

export async function dispatchAlertsForTransition(
  params: {
    ownerId: string;
    incidentId: string | null;
    eventType: 'down' | 'recovery';
    monitorName: string;
    monitorUrl: string;
    reason: string;
    durationSeconds: number | null;
  },
  store: PulseMonitorStore,
  urlOpts: AlertDispatchOptions = {},
) {
  const channels = await store.getEnabledChannelsForEvent(params.ownerId, params.eventType);
  if (channels.length === 0) return [];

  return Promise.all(
    channels.slice(0, 10).map((channel) =>
      dispatchChannelNotification(
        {
          ownerId: params.ownerId,
          incidentId: params.incidentId,
          eventType: params.eventType,
          monitorName: params.monitorName,
          monitorUrl: params.monitorUrl,
          reason: params.reason,
          durationSeconds: params.durationSeconds,
          channel: { id: channel.id, type: channel.type, target: channel.target },
        },
        store,
        urlOpts,
      ),
    ),
  );
}

export async function sendSubscriberConfirmationEmail(
  params: {
    statusPageId: string;
    statusPageSlug: string;
    statusPageTitle: string;
    subscriberId: string;
    email: string;
    rawConfirmToken: string;
    rawUnsubscribeToken: string;
    baseUrl: string;
  },
  store: PulseMonitorStore,
  emailOptions: SendEmailOptions = {},
): Promise<SubscriberDeliveryRecord> {
  const safeTitle = String(params.statusPageTitle || 'Status Page').slice(0, 120);
  const baseUrl = params.baseUrl.replace(/\/+$/, '');
  const confirmUrl = `${baseUrl}/?status=${encodeURIComponent(params.statusPageSlug)}&confirm=${encodeURIComponent(params.rawConfirmToken)}`;
  const unsubscribeUrl = `${baseUrl}/?status=${encodeURIComponent(params.statusPageSlug)}&unsubscribe=${encodeURIComponent(params.rawUnsubscribeToken)}`;
  const subject = `[${safeTitle}] Confirm your status alert subscription`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px;">
      <h2 style="margin: 0 0 12px 0; font-size: 18px;">Confirm your subscription</h2>
      <p style="margin: 0 0 12px 0;">You requested email alerts for outages and recoveries on <strong>${escapeHtml(safeTitle)}</strong>.</p>
      <p style="margin: 0 0 20px 0;">
        <a href="${escapeHtml(confirmUrl)}" style="display: inline-block; background: #1d4ed8; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 18px; border-radius: 6px;">Confirm Subscription</a>
      </p>
      <p style="margin: 0 0 12px 0; font-size: 12px; color: #475569;">This confirmation link expires in 24 hours. You will not receive incident alerts until confirmed.</p>
      <p style="margin: 16px 0 0 0; font-size: 12px; color: #64748b;">
        Didn't request this? <a href="${escapeHtml(unsubscribeUrl)}" style="color: #475569;">Cancel / unsubscribe</a>.
      </p>
    </div>
  `;

  const text = `Confirm your subscription for ${safeTitle}\n\nConfirm here (expires in 24 hours): ${confirmUrl}\n\nIf you did not request this, ignore this email or unsubscribe: ${unsubscribeUrl}`;

  const outcome = await sendResendEmail(
    {
      to: params.email,
      subject,
      html,
      text,
    },
    emailOptions,
  );

  return store.recordSubscriberNotificationDelivery({
    statusPageId: params.statusPageId,
    subscriberId: params.subscriberId,
    incidentId: null,
    eventType: 'confirm',
    status: outcome.status,
    attempts: outcome.attempts,
    errorMessage: outcome.errorMessage,
  });
}

export async function dispatchSubscriberAlertsForMonitorTransition(
  params: {
    monitorId: string;
    incidentId: string | null;
    eventType: 'down' | 'recovery';
    monitorName: string;
    reason: string;
    durationSeconds: number | null;
  },
  store: PulseMonitorStore,
  options: AlertDispatchOptions = {},
): Promise<SubscriberDeliveryRecord[]> {
  const targets = await store.listPublishedSubscriberTargetsForMonitor(
    params.monitorId,
    params.incidentId,
    params.eventType,
  );
  if (targets.length === 0) return [];

  const safeMonitorName = String(params.monitorName || 'Monitored Service').slice(0, 120);
  const safeReason = String(params.reason || 'Status update detected').slice(0, 300);
  const baseUrl = (options.publicBaseUrl || resolvePublicAppBaseUrl()).replace(/\/+$/, '');

  const settled = await runBoundedBatch(targets, 5, async (target) => {
    const { rawToken: rawUnsubToken, tokenHash: unsubTokenHash } = generateSubscriberToken();
    const statusPageUrl = `${baseUrl}/?status=${encodeURIComponent(target.statusPageSlug)}`;
    const unsubscribeUrl = `${baseUrl}/?status=${encodeURIComponent(target.statusPageSlug)}&unsubscribe=${encodeURIComponent(rawUnsubToken)}`;

    const subject =
      params.eventType === 'down'
        ? `[${target.statusPageTitle}] Service Disruption: ${safeMonitorName}`
        : `[${target.statusPageTitle}] Service Recovered: ${safeMonitorName}`;

    const durationHtml =
      params.eventType === 'recovery' && typeof params.durationSeconds === 'number'
        ? `<p style="margin: 0 0 8px 0;"><strong>Outage duration:</strong> ${Math.max(0, Math.round(params.durationSeconds))} seconds</p>`
        : '';

    const durationText =
      params.eventType === 'recovery' && typeof params.durationSeconds === 'number'
        ? `\nOutage duration: ${Math.max(0, Math.round(params.durationSeconds))} seconds`
        : '';

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 8px;">
        <h2 style="margin: 0 0 12px 0; font-size: 18px;">${escapeHtml(subject)}</h2>
        <p style="margin: 0 0 8px 0;"><strong>Status Page:</strong> ${escapeHtml(target.statusPageTitle)}</p>
        <p style="margin: 0 0 8px 0;"><strong>Service:</strong> ${escapeHtml(safeMonitorName)}</p>
        <p style="margin: 0 0 8px 0;"><strong>Update:</strong> ${escapeHtml(safeReason)}</p>
        ${durationHtml}
        <p style="margin: 16px 0 12px 0;">
          <a href="${escapeHtml(statusPageUrl)}" style="color: #1d4ed8; font-weight: 600;">View Live Status Page</a>
        </p>
        <p style="margin: 16px 0 0 0; font-size: 12px; color: #64748b;">
          You are receiving this because you confirmed updates for ${escapeHtml(target.statusPageTitle)}.
          <a href="${escapeHtml(unsubscribeUrl)}" style="color: #475569;">Unsubscribe</a>
        </p>
      </div>
    `;

    const text = `${subject}\nStatus Page: ${target.statusPageTitle}\nService: ${safeMonitorName}\nUpdate: ${safeReason}${durationText}\nView Status Page: ${statusPageUrl}\nUnsubscribe: ${unsubscribeUrl}`;

    const outcome = await sendResendEmail(
      {
        to: target.email,
        subject,
        html,
        text,
      },
      options.emailOptions,
    );

    return store.recordSubscriberNotificationDelivery({
      statusPageId: target.statusPageId,
      subscriberId: target.subscriberId,
      incidentId: params.incidentId,
      eventType: params.eventType,
      status: outcome.status,
      attempts: outcome.attempts,
      errorMessage: outcome.errorMessage,
      unsubscribeTokenHash: unsubTokenHash,
    });
  });

  return settled
    .filter((r): r is PromiseFulfilledResult<SubscriberDeliveryRecord> => r.status === 'fulfilled')
    .map((r) => r.value);
}
