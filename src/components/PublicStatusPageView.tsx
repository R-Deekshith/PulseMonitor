import { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Mail, RefreshCw, XCircle } from 'lucide-react';
import {
  confirmSubscriberToken,
  fetchPublicStatusPage,
  subscribeToPublicStatusPage,
  unsubscribeSubscriberToken,
} from '../lib/apiClient.ts';
import { formatDuration } from '../lib/metrics.ts';
import type { PublicStatusPageSnapshot } from '../types/pulsemonitor.ts';
import { StatusText } from './StatusText.tsx';

interface PublicStatusPageViewProps {
  slug: string;
  confirmToken?: string | null;
  unsubscribeToken?: string | null;
  onClearSubscriberAction?: () => void;
  onExitPublic: () => void;
}

export function PublicStatusPageView({
  slug,
  confirmToken,
  unsubscribeToken,
  onClearSubscriberAction,
  onExitPublic,
}: PublicStatusPageViewProps) {
  const [snapshot, setSnapshot] = useState<PublicStatusPageSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [subscribeFeedback, setSubscribeFeedback] = useState<{
    tone: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [tokenActionFeedback, setTokenActionFeedback] = useState<{
    tone: 'loading' | 'success' | 'error';
    message: string;
  } | null>(null);

  const loadSnapshot = async () => {
    setLoading(true);
    try {
      const data = await fetchPublicStatusPage(slug);
      setSnapshot(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSnapshot();
  }, [slug]);

  useEffect(() => {
    if (!confirmToken && !unsubscribeToken) return;
    let active = true;

    const runAction = async () => {
      setTokenActionFeedback({
        tone: 'loading',
        message: confirmToken ? 'Confirming your email subscription...' : 'Processing unsubscribe request...',
      });
      try {
        if (confirmToken) {
          const res = await confirmSubscriberToken(confirmToken);
          if (!active) return;
          setTokenActionFeedback({ tone: 'success', message: res.message });
        } else if (unsubscribeToken) {
          const res = await unsubscribeSubscriberToken(unsubscribeToken);
          if (!active) return;
          setTokenActionFeedback({ tone: 'success', message: res.message });
        }
      } catch (err) {
        if (!active) return;
        setTokenActionFeedback({
          tone: 'error',
          message: err instanceof Error ? err.message : 'Unable to verify subscriber link.',
        });
      } finally {
        if (active) {
          onClearSubscriberAction?.();
        }
      }
    };

    void runAction();
    return () => {
      active = false;
    };
  }, [confirmToken, unsubscribeToken]);

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubscribeFeedback(null);
    const trimmed = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setSubscribeFeedback({ tone: 'error', message: 'Please enter a valid email address.' });
      return;
    }

    setSubmitting(true);
    try {
      const res = await subscribeToPublicStatusPage(slug, trimmed);
      setEmail('');
      setSubscribeFeedback({
        tone: res.deliveryStatus === 'skipped' ? 'warning' : 'success',
        message: res.message,
      });
    } catch (err) {
      setSubscribeFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Unable to subscribe right now. Please try again later.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600">Loading public status page...</div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center">
          <XCircle className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h1 className="font-display text-lg font-bold text-slate-900 mb-2">
            Status page not found
          </h1>
          <p className="text-sm text-slate-600 mb-6">
            This status page either does not exist or is currently unpublished.
          </p>
          <button
            type="button"
            onClick={onExitPublic}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to PulseMonitor</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
          <div className="font-display text-lg font-bold text-slate-900 truncate">
            {snapshot.title}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={loadSnapshot}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onExitPublic}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
              aria-label="Back to PulseMonitor"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to PulseMonitor</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-10 space-y-8">
        {tokenActionFeedback && (
          <div
            role="status"
            className={`border rounded-xl px-5 py-4 text-xs flex items-center justify-between gap-4 ${
              tokenActionFeedback.tone === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : tokenActionFeedback.tone === 'error'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-slate-100 border-slate-200 text-slate-700'
            }`}
          >
            <span>{tokenActionFeedback.message}</span>
            {tokenActionFeedback.tone !== 'loading' && (
              <button
                type="button"
                onClick={() => setTokenActionFeedback(null)}
                className="font-semibold underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            )}
          </div>
        )}

        {/* Overall Banner */}
        <div
          className={`border rounded-xl p-6 flex items-center justify-between gap-4 ${
            snapshot.overallStatus === 'operational'
              ? 'bg-emerald-50 border-emerald-200'
              : snapshot.overallStatus === 'down'
                ? 'bg-red-50 border-red-200'
                : 'bg-amber-50 border-amber-200'
          }`}
        >
          <div className="flex items-center gap-3">
            <CheckCircle2
              className={`w-6 h-6 shrink-0 ${
                snapshot.overallStatus === 'operational'
                  ? 'text-emerald-700'
                  : snapshot.overallStatus === 'down'
                    ? 'text-red-700'
                    : 'text-amber-700'
              }`}
            />
            <div>
              <h1 className="font-display text-lg font-bold text-slate-900">
                {snapshot.overallStatus === 'operational'
                  ? 'All Systems Operational'
                  : snapshot.overallStatus === 'down'
                    ? 'Service Disruption Detected'
                    : snapshot.overallStatus === 'degraded'
                      ? 'Partial Service Degradation'
                      : 'Monitoring Initialized'}
              </h1>
              {snapshot.description && (
                <p className="text-xs text-slate-700 mt-0.5">{snapshot.description}</p>
              )}
            </div>
          </div>
          <span className="text-xs text-slate-600 whitespace-nowrap tabular-nums">
            Updated {snapshot.updatedAt ? snapshot.updatedAt.toLocaleTimeString() : 'recently'}
          </span>
        </div>

        {/* Service Components */}
        <section className="border border-slate-200 bg-white rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="font-display text-base font-semibold text-slate-900">Monitored Services</h2>
          </div>
          {snapshot.monitors.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No public service components selected yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {snapshot.monitors.map((mon) => (
                <div key={mon.id} className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-sm text-slate-900">{mon.name}</div>
                    <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                      Uptime: {mon.uptime24h !== null ? `${mon.uptime24h.toFixed(2)}%` : '—'} &middot; Avg latency:{' '}
                      {mon.avgLatency24h !== null ? `${mon.avgLatency24h} ms` : '—'}
                    </div>
                  </div>
                  <StatusText status={mon.status} />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Recent Incidents */}
        <section className="border border-slate-200 bg-white rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="font-display text-base font-semibold text-slate-900">Recent Incident History</h2>
          </div>
          {snapshot.recentIncidents.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No incidents reported for these services.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {snapshot.recentIncidents.map((inc) => (
                <div key={inc.id} className="px-6 py-4">
                  <div className="flex items-center justify-between gap-4 mb-1">
                    <span className="font-medium text-sm text-slate-900">{inc.monitorName}</span>
                    <StatusText status={inc.status} />
                  </div>
                  <p className="text-xs text-slate-600 mb-1.5">{inc.reason}</p>
                  <div className="text-xs text-slate-500 tabular-nums">
                    Started {new Date(inc.startedAt).toLocaleString()} &middot; Duration:{' '}
                    {formatDuration(inc.durationSeconds)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Email Subscriber Signup */}
        <section className="border border-slate-200 bg-white rounded-xl p-6">
          <div className="flex items-center gap-2 mb-2">
            <Mail className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Subscribe to Status Updates
            </h2>
          </div>
          <p className="text-xs text-slate-600 mb-4">
            Enter your email to receive a confirmation link. Confirmed subscribers are notified when outages or recoveries are published for this status page.
          </p>
          <form onSubmit={handleSubscribe} className="flex flex-col sm:flex-row gap-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
              className="flex-1 px-3.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {submitting ? 'Submitting...' : 'Subscribe'}
            </button>
          </form>
          {subscribeFeedback && (
            <p
              className={`text-xs mt-3 ${
                subscribeFeedback.tone === 'error'
                  ? 'text-red-700'
                  : subscribeFeedback.tone === 'warning'
                    ? 'text-amber-700'
                    : 'text-emerald-700'
              }`}
            >
              {subscribeFeedback.message}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
