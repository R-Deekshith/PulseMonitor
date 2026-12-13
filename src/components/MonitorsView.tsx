import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { listMonitorChecks } from '../lib/apiClient.ts';
import { calculateWindowStats, formatRelativeTime } from '../lib/metrics.ts';
import type { HttpMethod, Monitor, MonitorCheck, MonitorType, PlanLimits } from '../types/pulsemonitor.ts';
import { StatusText } from './StatusText.tsx';

async function authenticatedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { authFetch } = await import('../lib/firebase.ts');
  return authFetch(input, init);
}

interface MonitorsViewProps {
  uid: string;
  monitors: Monitor[];
  selectedMonitor: Monitor | null;
  onSelectMonitor: (monitor: Monitor | null) => void;
  onCreateMonitor: (input: {
    name: string;
    url: string;
    type: MonitorType;
    method: HttpMethod;
    expectedStatusCodes: number[];
    customHeaders: Record<string, string>;
    intervalSeconds: number;
    failureThreshold: number;
    recoveryThreshold: number;
  }) => Promise<void>;
  onUpdateMonitor: (
    monitor: Monitor,
    input: {
      name: string;
      url: string;
      type: MonitorType;
      method: HttpMethod;
      expectedStatusCodes: number[];
      customHeaders: Record<string, string>;
      intervalSeconds: number;
      failureThreshold: number;
      recoveryThreshold: number;
    },
  ) => Promise<void>;
  onTogglePause: (monitor: Monitor) => Promise<void>;
  onDeleteMonitor: (monitor: Monitor) => Promise<void>;
  onRunSingleCheck: (monitor: Monitor) => Promise<void>;
  checkingMonitorId: string | null;
  monitorLimit: number;
  limits: PlanLimits;
}

export function MonitorsView({
  uid,
  monitors,
  selectedMonitor,
  onSelectMonitor,
  onCreateMonitor,
  onUpdateMonitor,
  onTogglePause,
  onDeleteMonitor,
  onRunSingleCheck,
  checkingMonitorId,
  monitorLimit,
  limits,
}: MonitorsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'operational' | 'down' | 'paused'>('all');
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Monitor | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [url, setUrl] = useState('https://');
  const [type, setType] = useState<MonitorType>('website');
  const [method, setMethod] = useState<HttpMethod>('GET');
  const [expectedCodesText, setExpectedCodesText] = useState('200, 201, 204, 301, 302');
  const [headersText, setHeadersText] = useState('');
  const [failureThreshold, setFailureThreshold] = useState(2);
  const [recoveryThreshold, setRecoveryThreshold] = useState(1);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Detail state
  const [detailChecks, setDetailChecks] = useState<MonitorCheck[]>([]);
  const [loadingChecks, setLoadingChecks] = useState(false);
  const [rangeWindow, setRangeWindow] = useState<'24h' | '7d' | '30d' | 'custom'>('24h');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  useEffect(() => {
    if (!selectedMonitor) {
      setDetailChecks([]);
      return;
    }
    let active = true;
    setLoadingChecks(true);
    setPage(1);
    listMonitorChecks(selectedMonitor.id, 250)
      .then((rows) => {
        if (active) setDetailChecks(rows);
      })
      .finally(() => {
        if (active) setLoadingChecks(false);
      });
    return () => {
      active = false;
    };
  }, [selectedMonitor?.id, selectedMonitor?.totalChecks]);

  const filteredMonitors = useMemo(() => {
    return monitors.filter((m) => {
      const matchesSearch =
        !searchQuery.trim() ||
        m.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        m.url.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'down'
          ? m.status === 'down' || m.status === 'degraded'
          : m.status === statusFilter);
      return matchesSearch && matchesStatus;
    });
  }, [monitors, searchQuery, statusFilter]);

  const openCreateModal = () => {
    setEditingMonitor(null);
    setName('');
    setUrl('https://');
    setType('website');
    setMethod('GET');
    setExpectedCodesText('200, 201, 204, 301, 302');
    setHeadersText('');
    setFailureThreshold(2);
    setRecoveryThreshold(1);
    setFormError(null);
    setShowFormModal(true);
  };

  const openEditModal = (mon: Monitor) => {
    setEditingMonitor(mon);
    setName(mon.name);
    setUrl(mon.url);
    setType(mon.type);
    setMethod(mon.method);
    setExpectedCodesText(mon.expectedStatusCodes.join(', '));
    setHeadersText(
      Object.entries(mon.customHeaders || {})
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
    );
    setFailureThreshold(mon.failureThreshold);
    setRecoveryThreshold(mon.recoveryThreshold);
    setFormError(null);
    setShowFormModal(true);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!editingMonitor && monitors.length >= monitorLimit) {
      setFormError(`Free plan limit reached (${monitorLimit} monitors). Remove an unused monitor to add another.`);
      return;
    }

    if (!name.trim()) {
      setFormError('Monitor name is required.');
      return;
    }

    const parsedCodes = expectedCodesText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 100 && n <= 599);

    if (parsedCodes.length === 0) {
      setFormError('Specify at least one valid HTTP status code (e.g. 200).');
      return;
    }

    const parsedHeaders: Record<string, string> = {};
    if (headersText.trim()) {
      for (const line of headersText.split('\n')) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        const lower = k.toLowerCase();
        if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') {
          setFormError(`Header "${k}" is blocked for security. Never store secrets in monitor headers.`);
          return;
        }
        if (k && v) parsedHeaders[k] = v.slice(0, 256);
      }
    }

    setSaving(true);
    try {
      // Server-side SSRF & DNS validation before persisting
      const valResp = await authenticatedFetch('/api/monitors/validate-url', {
        method: 'POST',
        body: JSON.stringify({ url: url.trim() }),
      });
      const valData = (await valResp.json()) as { valid?: boolean; error?: string };
      if (!valResp.ok || !valData.valid) {
        setFormError(valData.error || 'Target URL failed security validation.');
        setSaving(false);
        return;
      }

      const payload = {
        name: name.trim(),
        url: url.trim(),
        type,
        method,
        expectedStatusCodes: parsedCodes.slice(0, 10),
        customHeaders: parsedHeaders,
        intervalSeconds: limits.defaultIntervalSeconds,
        failureThreshold,
        recoveryThreshold,
      };

      if (editingMonitor) {
        await onUpdateMonitor(editingMonitor, payload);
      } else {
        await onCreateMonitor(payload);
      }
      setShowFormModal(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save monitor.');
    } finally {
      setSaving(false);
    }
  };

  const renderFormModal = () => (
    <>
      {/* Add / Edit Monitor Modal */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="font-display text-lg font-bold text-slate-900">
                {editingMonitor ? 'Edit Monitor' : 'Add Website or API Monitor'}
              </h2>
              <button
                type="button"
                onClick={() => setShowFormModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
                {formError}
              </div>
            )}

            <form onSubmit={handleSubmitForm} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Monitor Name</label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Production Marketing Site"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Target URL (HTTPS or HTTP)</label>
                <input
                  type="url"
                  required
                  maxLength={500}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/health"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Monitor Type</label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as MonitorType)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="website">Website</option>
                    <option value="api">API Endpoint</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">HTTP Method</label>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value as HttpMethod)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="GET">GET</option>
                    <option value="HEAD">HEAD</option>
                    <option value="POST">POST</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Expected HTTP Status Codes (comma-separated)
                </label>
                <input
                  type="text"
                  value={expectedCodesText}
                  onChange={(e) => setExpectedCodesText(e.target.value)}
                  placeholder="200, 201, 204"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Failures Before Incident
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={failureThreshold}
                    onChange={(e) => setFailureThreshold(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Successes Before Recovery
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={recoveryThreshold}
                    onChange={(e) => setRecoveryThreshold(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Custom Non-Secret Headers (optional, one per line: Key: Value)
                </label>
                <textarea
                  rows={2}
                  value={headersText}
                  onChange={(e) => setHeadersText(e.target.value)}
                  placeholder="Accept: application/json"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFormModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Validating & Saving...' : editingMonitor ? 'Save Changes' : 'Create Monitor'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );

  // Detail View
  if (selectedMonitor) {
    const now = Date.now();
    const stats24h = calculateWindowStats(detailChecks, now - 24 * 60 * 60 * 1000, now);
    const stats7d = calculateWindowStats(detailChecks, now - 7 * 24 * 60 * 60 * 1000, now);
    const stats30d = calculateWindowStats(detailChecks, now - 30 * 24 * 60 * 60 * 1000, now);

    const activeWindowBounds = (() => {
      if (rangeWindow === '24h') return { start: now - 24 * 3600 * 1000, end: now };
      if (rangeWindow === '7d') return { start: now - 7 * 24 * 3600 * 1000, end: now };
      if (rangeWindow === '30d') return { start: now - 30 * 24 * 3600 * 1000, end: now };
      const s = customStartDate ? new Date(customStartDate).getTime() : 0;
      const e = customEndDate ? new Date(`${customEndDate}T23:59:59`).getTime() : now;
      return { start: Number.isNaN(s) ? 0 : s, end: Number.isNaN(e) ? now : e };
    })();

    const activeStats = calculateWindowStats(detailChecks, activeWindowBounds.start, activeWindowBounds.end);
    const filteredHistory = detailChecks.filter((c) => {
      const t = c.checkedAt.getTime();
      return t >= activeWindowBounds.start && t <= activeWindowBounds.end;
    });
    const totalPages = Math.max(1, Math.ceil(filteredHistory.length / pageSize));
    const currentPageRows = filteredHistory.slice((page - 1) * pageSize, page * pageSize);

    // Prepare up to 40 recent checks for latency sparkline (chronological left->right)
    const chartPoints = [...filteredHistory].slice(0, 40).reverse();
    const maxLat = Math.max(100, ...chartPoints.map((c) => c.responseTimeMs));

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => onSelectMonitor(null)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-2 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Monitors</span>
            </button>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl font-bold text-slate-900 truncate">
                {selectedMonitor.name}
              </h1>
              <StatusText status={selectedMonitor.status} />
            </div>
            <p className="font-mono text-xs text-slate-500 mt-1 truncate">{selectedMonitor.url}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={checkingMonitorId === selectedMonitor.id || selectedMonitor.status === 'paused'}
              onClick={() => onRunSingleCheck(selectedMonitor)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingMonitorId === selectedMonitor.id ? 'animate-spin' : ''}`} />
              <span>Run Check</span>
            </button>
            <button
              type="button"
              onClick={() => onTogglePause(selectedMonitor)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              {selectedMonitor.status === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              <span>{selectedMonitor.status === 'paused' ? 'Resume' : 'Pause'}</span>
            </button>
            <button
              type="button"
              onClick={() => openEditModal(selectedMonitor)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>
          </div>
        </div>

        {/* Window Selector */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(['24h', '7d', '30d', 'custom'] as const).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => {
                  setRangeWindow(w);
                  setPage(1);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  rangeWindow === w ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {w === 'custom' ? 'Custom Range' : `Last ${w}`}
              </button>
            ))}
          </div>

          {rangeWindow === 'custom' && (
            <div className="flex items-center gap-2 text-xs">
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => {
                  setCustomStartDate(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-700"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => {
                  setCustomEndDate(e.target.value);
                  setPage(1);
                }}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-700"
              />
            </div>
          )}
        </div>

        {/* Uptime & Latency Breakdown */}
        <div className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 bg-white rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-5">
            <div className="text-xs text-slate-500 mb-1">Last 24h Uptime</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {stats24h.uptimePercent !== null ? `${stats24h.uptimePercent.toFixed(2)}%` : '—'}
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {stats24h.successfulChecks} / {stats24h.totalChecks} checks
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs text-slate-500 mb-1">Last 7d Uptime</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {stats7d.uptimePercent !== null ? `${stats7d.uptimePercent.toFixed(2)}%` : '—'}
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {stats7d.successfulChecks} / {stats7d.totalChecks} checks
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs text-slate-500 mb-1">Last 30d Uptime</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {stats30d.uptimePercent !== null ? `${stats30d.uptimePercent.toFixed(2)}%` : '—'}
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {stats30d.successfulChecks} / {stats30d.totalChecks} checks
            </div>
          </div>
          <div className="p-5">
            <div className="text-xs text-slate-500 mb-1">Selected Window Latency</div>
            <div className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
              {activeStats.avgLatencyMs !== null ? `${activeStats.avgLatencyMs} ms` : '—'}
            </div>
            <div className="text-xs text-slate-500 mt-1 tabular-nums">
              {activeStats.minLatencyMs !== null
                ? `Min ${activeStats.minLatencyMs} ms · P95 ${activeStats.p95LatencyMs} ms`
                : 'No latency samples'}
            </div>
          </div>
        </div>

        {/* Real Response Time Bar Chart */}
        <div className="border border-slate-200 bg-white rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Response Time History (Last {chartPoints.length} Checks)
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              Interval: {Math.round(selectedMonitor.intervalSeconds / 60)}m &middot; Fail threshold: {selectedMonitor.failureThreshold}
            </span>
          </div>
          {chartPoints.length === 0 ? (
            <div className="h-32 flex items-center justify-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
              No check measurements recorded in this date window yet.
            </div>
          ) : (
            <div className="h-36 flex items-end gap-1.5 pt-4">
              {chartPoints.map((pt) => {
                const heightPct = Math.max(8, Math.round((pt.responseTimeMs / maxLat) * 100));
                return (
                  <div
                    key={pt.id}
                    title={`${pt.checkedAt.toLocaleString()} — ${pt.success ? 'OK' : pt.errorCategory} (${pt.responseTimeMs} ms)`}
                    className="flex-1 h-full flex items-end"
                  >
                    <div
                      className={`w-full rounded-t transition-opacity hover:opacity-80 ${
                        pt.success ? 'bg-emerald-600' : 'bg-red-600'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Paginated Check History */}
        <div className="border border-slate-200 bg-white rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Check Log ({filteredHistory.length} records)
            </h2>
            <div className="text-xs text-slate-500">
              Uptime = Successful checks / Total valid checks &times; 100
            </div>
          </div>

          {loadingChecks ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading check history...</div>
          ) : currentPageRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No check records match this filter.</div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                    <tr>
                      <th className="px-6 py-2.5 font-medium">Timestamp (UTC)</th>
                      <th className="px-4 py-2.5 font-medium">Result</th>
                      <th className="px-4 py-2.5 font-medium text-right">Status</th>
                      <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                      <th className="px-6 py-2.5 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {currentPageRows.map((chk) => (
                      <tr key={chk.id} className="hover:bg-slate-50">
                        <td className="px-6 py-2.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {chk.checkedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={`text-xs font-medium ${chk.success ? 'text-emerald-700' : 'text-red-700'}`}>
                            {chk.success ? 'Success' : chk.errorCategory}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {chk.statusCode ?? '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {chk.responseTimeMs} ms
                        </td>
                        <td className="px-6 py-2.5 text-xs text-slate-600 max-w-xs truncate">
                          {chk.errorMessage || 'Expected status confirmed'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-6 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 rounded bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Previous</span>
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 rounded bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    <span>Next</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      {renderFormModal()}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Monitors</h1>
          <p className="text-sm text-slate-600 tabular-nums">
            {monitors.length} of {monitorLimit} monitors used on your plan &middot; 5-minute check frequency
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Add Monitor</span>
        </button>
      </div>

      {/* Filters & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-xs w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search monitors or URLs..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(['all', 'operational', 'down', 'paused'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setStatusFilter(f)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                statusFilter === f ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {/* Monitor Table */}
      <div className="border border-slate-200 bg-white rounded-xl overflow-hidden">
        {filteredMonitors.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600 mb-4">
              {monitors.length === 0
                ? 'You have not added any monitors yet.'
                : 'No monitors match your search or status filter.'}
            </p>
            {monitors.length === 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add Your First Monitor</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                <tr>
                  <th className="px-6 py-3 font-medium">Service</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium text-right">Uptime</th>
                  <th className="px-4 py-3 font-medium text-right">Response</th>
                  <th className="px-4 py-3 font-medium text-right">Last Check</th>
                  <th className="px-6 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredMonitors.map((mon) => (
                  <tr key={mon.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-3.5">
                      <button
                        type="button"
                        onClick={() => onSelectMonitor(mon)}
                        className="text-left group cursor-pointer"
                      >
                        <div className="font-medium text-slate-900 group-hover:text-blue-700 transition-colors">
                          {mon.name}
                        </div>
                        <div className="font-mono text-xs text-slate-500 truncate max-w-[260px]">
                          {mon.url}
                        </div>
                      </button>
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusText status={mon.status} />
                    </td>
                    <td className="px-4 py-3.5 text-xs text-slate-600 uppercase">
                      {mon.type} &middot; {mon.method}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-900 tabular-nums">
                      {mon.uptime24h !== null ? `${mon.uptime24h.toFixed(2)}%` : '—'}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {mon.lastResponseTimeMs !== null ? `${mon.lastResponseTimeMs} ms` : '—'}
                    </td>
                    <td className="px-4 py-3.5 text-right text-xs text-slate-500 whitespace-nowrap tabular-nums">
                      {formatRelativeTime(mon.lastCheckAt)}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          title="Run immediate check"
                          disabled={checkingMonitorId === mon.id || mon.status === 'paused'}
                          onClick={() => onRunSingleCheck(mon)}
                          className="p-1.5 text-slate-600 hover:text-blue-700 rounded hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                        >
                          <RefreshCw className={`w-4 h-4 ${checkingMonitorId === mon.id ? 'animate-spin' : ''}`} />
                        </button>
                        <button
                          type="button"
                          title={mon.status === 'paused' ? 'Resume monitoring' : 'Pause monitoring'}
                          onClick={() => onTogglePause(mon)}
                          className="p-1.5 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          {mon.status === 'paused' ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          title="Edit monitor"
                          onClick={() => openEditModal(mon)}
                          className="p-1.5 text-slate-600 hover:text-slate-900 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          title="Delete monitor"
                          onClick={() => setConfirmDelete(mon)}
                          className="p-1.5 text-slate-600 hover:text-red-700 rounded hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {renderFormModal()}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h2 className="font-display text-lg font-bold text-slate-900 mb-2">Delete Monitor</h2>
            <p className="text-sm text-slate-600 mb-6">
              Are you sure you want to delete <strong>{confirmDelete.name}</strong> and its check history? This action cannot be undone.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = confirmDelete;
                  setConfirmDelete(null);
                  await onDeleteMonitor(target);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800 cursor-pointer"
              >
                Delete Monitor
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
