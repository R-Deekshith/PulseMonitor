import type { StatusPulseStore } from './db/types.ts';
import { sendResendEmail, sendWebhookNotification } from './notifications.ts';
import type { ValidateUrlOptions } from './ssrf.ts';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface DispatchChannelPayload {
  id: string | null;
  type: 'email' | 'webhook';
  target: string;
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
  store: StatusPulseStore,
  urlOpts: ValidateUrlOptions = {},
) {
  const safeName = String(params.monitorName || 'Monitored Service').slice(0, 120);
  const safeUrl = String(params.monitorUrl || '').slice(0, 500);
  const safeReason = String(params.reason || 'Status check change detected').slice(0, 300);

  let outcome;
  if (params.channel.type === 'email') {
    const subjectPrefix =
      params.eventType === 'down'
        ? `[StatusPulse Alert] ${safeName} is DOWN`
        : params.eventType === 'recovery'
          ? `[StatusPulse Recovered] ${safeName} is UP`
          : `[StatusPulse Test] Notification test for ${safeName}`;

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
        <p style="margin: 16px 0 0 0; font-size: 12px; color: #64748b;">Sent by StatusPulse Monitoring</p>
      </div>
    `;
    const text = `${subjectPrefix}\nMonitor: ${safeName}\nEndpoint: ${safeUrl}\nDetails: ${safeReason}`;
    outcome = await sendResendEmail({
      to: params.channel.target,
      subject: subjectPrefix,
      html,
      text,
    });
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
  store: StatusPulseStore,
  urlOpts: ValidateUrlOptions = {},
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
