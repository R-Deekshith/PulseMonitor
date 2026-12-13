import { useState } from 'react';
import { Bell, Plus, Send, Shield, Trash2, User } from 'lucide-react';
import type {
  AlertChannel,
  AuditLogEntry,
  Monitor,
  NotificationDelivery,
  PlanLimits,
  ServerCapabilities,
  UserProfile,
} from '../types/pulsemonitor.ts';

interface SettingsViewProps {
  profile: UserProfile | null;
  monitors: Monitor[];
  channels: AlertChannel[];
  deliveries: NotificationDelivery[];
  auditLogs: AuditLogEntry[];
  limits: PlanLimits;
  capabilities: ServerCapabilities;
  onUpdateProfileName: (displayName: string) => Promise<void>;
  onCreateChannel: (input: {
    name: string;
    type: 'email' | 'webhook';
    target: string;
    notifyDown: boolean;
    notifyRecovery: boolean;
  }) => Promise<void>;
  onToggleChannel: (channel: AlertChannel) => Promise<void>;
  onDeleteChannel: (channel: AlertChannel) => Promise<void>;
  onTestChannel: (channel: AlertChannel) => Promise<void>;
  onRunRetentionCleanup: () => Promise<number>;
}

export function SettingsView({
  profile,
  monitors,
  channels,
  deliveries,
  auditLogs,
  limits,
  capabilities,
  onUpdateProfileName,
  onCreateChannel,
  onToggleChannel,
  onDeleteChannel,
  onTestChannel,
  onRunRetentionCleanup,
}: SettingsViewProps) {
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);

  // New Alert Channel form
  const [chName, setChName] = useState('');
  const [chType, setChType] = useState<'email' | 'webhook'>('email');
  const [chTarget, setChTarget] = useState('');
  const [notifyDown, setNotifyDown] = useState(true);
  const [notifyRecovery, setNotifyRecovery] = useState(true);
  const [chError, setChError] = useState<string | null>(null);
  const [savingCh, setSavingCh] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [cleanupMsg, setCleanupMsg] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingProfile(true);
    setProfileMsg(null);
    try {
      await onUpdateProfileName(displayName.trim());
      setProfileMsg('Account profile updated.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setChError(null);
    if (!chName.trim() || !chTarget.trim()) {
      setChError('Channel name and target are required.');
      return;
    }
    if (chType === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(chTarget.trim())) {
      setChError('Enter a valid email address.');
      return;
    }
    if (chType === 'webhook' && !/^https?:\/\/.+/.test(chTarget.trim())) {
      setChError('Webhook target must be a valid HTTP or HTTPS URL.');
      return;
    }

    setSavingCh(true);
    try {
      await onCreateChannel({
        name: chName.trim(),
        type: chType,
        target: chTarget.trim(),
        notifyDown,
        notifyRecovery,
      });
      setChName('');
      setChTarget('');
    } catch (err) {
      setChError(err instanceof Error ? err.message : 'Failed to create alert channel.');
    } finally {
      setSavingCh(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-900">Settings</h1>
        <p className="text-sm text-slate-600">
          Manage your account profile, notification channels, free-plan usage limits, and security audit history.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        {/* Account & Plan Usage */}
        <div className="lg:col-span-5 border border-slate-200 bg-white rounded-xl p-6 space-y-6">
          <div className="flex items-center gap-2">
            <User className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-base font-semibold text-slate-900">Account Settings</h2>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
              <input
                type="email"
                disabled
                value={profile?.email || ''}
                className="w-full px-3 py-2 text-sm bg-slate-50 text-slate-500 border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Display Name</label>
              <input
                type="text"
                maxLength={100}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={savingProfile}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
            >
              {savingProfile ? 'Saving...' : 'Save Account'}
            </button>
            {profileMsg && <p className="text-xs text-emerald-700">{profileMsg}</p>}
          </form>

          <div className="pt-5 border-t border-slate-200 space-y-2 text-xs">
            <div className="font-semibold text-slate-900">Plan Quota &amp; Retention</div>
            <div className="flex justify-between text-slate-600 tabular-nums">
              <span>Monitors Used</span>
              <span className="font-mono font-medium text-slate-900">
                {monitors.length} / {profile?.monitorLimit ?? limits.freePlanMaxMonitors}
              </span>
            </div>
            <div className="flex justify-between text-slate-600 tabular-nums">
              <span>Check Frequency</span>
              <span className="font-mono font-medium text-slate-900">
                Every {Math.round(limits.defaultIntervalSeconds / 60)} min
              </span>
            </div>
            <div className="flex justify-between text-slate-600 tabular-nums">
              <span>Raw History Retention</span>
              <span className="font-mono font-medium text-slate-900">{limits.retentionDays} days</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>PostgreSQL Storage</span>
              <span
                className={`font-medium ${
                  capabilities.databaseConnected
                    ? 'text-emerald-700'
                    : capabilities.databaseConfigured
                      ? 'text-red-700'
                      : 'text-amber-700'
                }`}
              >
                {capabilities.databaseConnected
                  ? 'Connected'
                  : capabilities.databaseConfigured
                    ? 'Connection Error'
                    : 'Set DATABASE_URL'}
              </span>
            </div>
            <div className="pt-2">
              <button
                type="button"
                disabled={cleaning || monitors.length === 0}
                onClick={async () => {
                  setCleaning(true);
                  setCleanupMsg(null);
                  try {
                    const removed = await onRunRetentionCleanup();
                    setCleanupMsg(`Retention sweep complete. Removed ${removed} expired check record(s) older than ${limits.retentionDays} days.`);
                  } finally {
                    setCleaning(false);
                  }
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                {cleaning ? 'Cleaning...' : 'Run 7-Day Retention Cleanup'}
              </button>
              {cleanupMsg && <p className="text-xs text-slate-600 mt-2">{cleanupMsg}</p>}
            </div>
          </div>
        </div>

        {/* Notification Channels */}
        <div className="lg:col-span-7 border border-slate-200 bg-white rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-slate-500" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Notification Preferences &amp; Webhooks
              </h2>
            </div>
            <span className="text-xs text-slate-500">
              {capabilities.resendConfigured ? 'Resend Email Active' : 'Resend API key optional in .env'}
            </span>
          </div>

          <form onSubmit={handleAddChannel} className="border border-slate-200 bg-slate-50 rounded-lg p-4 space-y-3">
            <div className="text-xs font-semibold text-slate-900">Add Alert Channel</div>
            {chError && (
              <div className="p-2.5 rounded border border-red-200 bg-red-50 text-xs text-red-800">{chError}</div>
            )}
            <div className="grid sm:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="Channel Name"
                maxLength={100}
                value={chName}
                onChange={(e) => setChName(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
              />
              <select
                value={chType}
                onChange={(e) => setChType(e.target.value as 'email' | 'webhook')}
                className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
              >
                <option value="email">Email (Resend)</option>
                <option value="webhook">Webhook (POST JSON)</option>
              </select>
              <input
                type="text"
                placeholder={chType === 'email' ? 'ops@company.com' : 'https://hooks.example.com/status'}
                maxLength={300}
                value={chTarget}
                onChange={(e) => setChTarget(e.target.value)}
                className="px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-4 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyDown}
                    onChange={(e) => setNotifyDown(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <span>Notify on outage</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyRecovery}
                    onChange={(e) => setNotifyRecovery(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700"
                  />
                  <span>Notify on recovery</span>
                </label>
              </div>
              <button
                type="submit"
                disabled={savingCh}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingCh ? 'Adding...' : 'Add Channel'}</span>
              </button>
            </div>
          </form>

          {channels.length === 0 ? (
            <p className="text-xs text-slate-500">
              No notification channels configured yet. Add an email address or webhook endpoint above.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {channels.map((ch) => (
                <div key={ch.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-900">
                      <span>{ch.name}</span>
                      <span className="text-xs font-normal text-slate-500 uppercase">({ch.type})</span>
                    </div>
                    <div className="font-mono text-xs text-slate-500 truncate">{ch.target}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={testingId === ch.id}
                      onClick={async () => {
                        setTestingId(ch.id);
                        try {
                          await onTestChannel(ch);
                        } finally {
                          setTestingId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      <span>{testingId === ch.id ? 'Sending...' : 'Test'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleChannel(ch)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      {ch.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteChannel(ch)}
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Delivery Logs */}
          <div>
            <h3 className="text-xs font-semibold text-slate-900 mb-2">Recent Delivery Records</h3>
            {deliveries.length === 0 ? (
              <p className="text-xs text-slate-500">No alert deliveries attempted yet.</p>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Event</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {deliveries.slice(0, 8).map((d) => (
                      <tr key={d.id}>
                        <td className="px-3 py-2 uppercase font-mono">{d.channelType}</td>
                        <td className="px-3 py-2 capitalize">{d.eventType}</td>
                        <td className={`px-3 py-2 font-medium ${d.status === 'sent' ? 'text-emerald-700' : d.status === 'failed' ? 'text-red-700' : 'text-amber-700'}`}>
                          {d.status}
                        </td>
                        <td className="px-3 py-2 text-slate-600 truncate max-w-[200px]">
                          {d.errorMessage || `Delivered in ${d.attempts} attempt(s)`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Security & Audit Log */}
      <div className="border border-slate-200 bg-white rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center gap-2">
          <Shield className="w-4 h-4 text-slate-500" />
          <h2 className="font-display text-base font-semibold text-slate-900">Account Security &amp; Audit Log</h2>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No audit events recorded yet.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {auditLogs.slice(0, 10).map((log) => (
              <div key={log.id} className="px-6 py-3 flex items-center justify-between gap-4 text-xs">
                <div className="text-slate-700">
                  <span className="font-mono text-slate-500 mr-2">{log.action}</span>
                  <span>{log.summary}</span>
                </div>
                <span className="text-slate-400 whitespace-nowrap tabular-nums">
                  {log.createdAt ? log.createdAt.toLocaleString() : '—'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
