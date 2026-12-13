import { Activity, AlertTriangle, ArrowRight, RefreshCw } from 'lucide-react';
import { calculateAggregateUptime, formatDuration, formatRelativeTime } from '../lib/metrics.ts';
import type { Incident, Monitor } from '../types/pulsemonitor.ts';
import { StatusText } from './StatusText.tsx';

interface OverviewViewProps {
  monitors: Monitor[];
  incidents: Incident[];
  loading: boolean;
  onNavigateMonitors: () => void;
  onNavigateIncidents: () => void;
  onSelectMonitor: (monitor: Monitor) => void;
  onRunAllChecks: () => void;
  runningChecks: boolean;
}

export function OverviewView({
  monitors,
  incidents,
  loading,
  onNavigateMonitors,
  onNavigateIncidents,
  onSelectMonitor,
  onRunAllChecks,
  runningChecks,
}: OverviewViewProps) {
  const operationalCount = monitors.filter((m) => m.status === 'operational').length;
  const downCount = monitors.filter((m) => m.status === 'down' || m.status === 'degraded').length;
  const pausedCount = monitors.filter((m) => m.status === 'paused').length;
  const { overallUptime, avgResponseTime } = calculateAggregateUptime(monitors);
  const activeIncidents = incidents.filter((i) => i.status === 'active');
  const recentIncidents = incidents.slice(0, 5);
  const recentActivity = [...monitors]
    .filter((m) => m.lastCheckAt)
    .sort((a, b) => (b.lastCheckAt?.getTime() || 0) - (a.lastCheckAt?.getTime() || 0))
    .slice(0, 8);

  if (loading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Monitoring Overview</h1>
          <p className="text-sm text-slate-600">
            Real-time health, uptime percentages, and recent activity across your monitored endpoints.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={runningChecks || monitors.filter((m) => m.status !== 'paused').length === 0}
            onClick={onRunAllChecks}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${runningChecks ? 'animate-spin' : ''}`} />
            <span>{runningChecks ? 'Running Checks...' : 'Run Due Checks'}</span>
          </button>
        </div>
      </div>

      {/* 6-Card KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-slate-200 bg-white rounded-xl divide-y md:divide-y-0 md:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Total Monitors</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">{monitors.length}</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Operational</div>
          <div className="font-mono text-2xl font-semibold text-emerald-700 tabular-nums">{operationalCount}</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Down / Degraded</div>
          <div className="font-mono text-2xl font-semibold text-red-700 tabular-nums">{downCount}</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Paused</div>
          <div className="font-mono text-2xl font-semibold text-slate-600 tabular-nums">{pausedCount}</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Overall Uptime</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {overallUptime !== null ? `${overallUptime.toFixed(2)}%` : '—'}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Avg Response</div>
          <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {avgResponseTime !== null ? `${avgResponseTime} ms` : '—'}
          </div>
        </div>
      </div>

      {activeIncidents.length > 0 && (
        <div className="border border-red-200 bg-red-50/70 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-red-900">
                {activeIncidents.length} active outage{activeIncidents.length === 1 ? '' : 's'} detected
              </div>
              <div className="text-xs text-red-800 mt-0.5">
                {activeIncidents.map((i) => i.monitorName).join(', ')}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateIncidents}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-800 hover:text-red-950 whitespace-nowrap cursor-pointer"
          >
            <span>Inspect Incidents</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {monitors.length === 0 ? (
        <div className="border border-slate-200 bg-white rounded-xl p-12 text-center">
          <Activity className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h2 className="font-display text-lg font-semibold text-slate-900 mb-1">
            No monitors configured yet
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto mb-6">
            Add your first website or API endpoint to start collecting real uptime and response-time measurements every five minutes.
          </p>
          <button
            type="button"
            onClick={onNavigateMonitors}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors cursor-pointer"
          >
            <span>Add First Monitor</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="grid lg:grid-cols-12 gap-6">
          {/* Recent Check Activity Table */}
          <div className="lg:col-span-7 border border-slate-200 bg-white rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-900">Recent Check Activity</h2>
              <button
                type="button"
                onClick={onNavigateMonitors}
                className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                View all monitors
              </button>
            </div>
            {recentActivity.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No checks executed yet. Click &ldquo;Run Due Checks&rdquo; to probe your monitors now.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                    <tr>
                      <th className="px-6 py-2.5 font-medium">Monitor</th>
                      <th className="px-4 py-2.5 font-medium">State</th>
                      <th className="px-4 py-2.5 font-medium text-right">HTTP</th>
                      <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                      <th className="px-6 py-2.5 font-medium text-right">Checked</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentActivity.map((mon) => (
                      <tr
                        key={mon.id}
                        onClick={() => onSelectMonitor(mon)}
                        className="hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <td className="px-6 py-3 font-medium text-slate-900 truncate max-w-[180px]">
                          {mon.name}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={mon.status} />
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {mon.lastStatusCode ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {mon.lastResponseTimeMs !== null ? `${mon.lastResponseTimeMs} ms` : '—'}
                        </td>
                        <td className="px-6 py-3 text-right text-xs text-slate-500 whitespace-nowrap tabular-nums">
                          {formatRelativeTime(mon.lastCheckAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent Incidents */}
          <div className="lg:col-span-5 border border-slate-200 bg-white rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-900">Recent Incidents</h2>
              <button
                type="button"
                onClick={onNavigateIncidents}
                className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                All incidents
              </button>
            </div>
            {recentIncidents.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Zero outages recorded. Confirmed consecutive failures will appear here automatically.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentIncidents.map((inc) => (
                  <div key={inc.id} className="px-6 py-4">
                    <div className="flex items-center justify-between gap-3 mb-1">
                      <span className="text-sm font-medium text-slate-900 truncate">{inc.monitorName}</span>
                      <StatusText status={inc.status} />
                    </div>
                    <p className="text-xs text-slate-600 line-clamp-2 mb-1.5">{inc.reason}</p>
                    <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                      <span>{inc.startedAt ? inc.startedAt.toLocaleString() : '—'}</span>
                      <span aria-hidden="true">&middot;</span>
                      <span>Duration: {formatDuration(inc.durationSeconds)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
