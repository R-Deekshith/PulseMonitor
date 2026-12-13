import { useState } from 'react';
import { CheckCircle2, MessageSquarePlus, ShieldAlert } from 'lucide-react';
import { formatDuration } from '../lib/metrics.ts';
import type { Incident } from '../types/pulsemonitor.ts';
import { StatusText } from './StatusText.tsx';

interface IncidentsViewProps {
  incidents: Incident[];
  onAddNote: (incident: Incident, message: string) => Promise<void>;
  onResolveIncident: (incident: Incident) => Promise<void>;
}

export function IncidentsView({ incidents, onAddNote, onResolveIncident }: IncidentsViewProps) {
  const [filter, setFilter] = useState<'all' | 'active' | 'resolved'>('all');
  const [noteText, setNoteText] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const visibleIncidents = incidents.filter((inc) =>
    filter === 'all' ? true : inc.status === filter,
  );

  const activeCount = incidents.filter((i) => i.status === 'active').length;
  const resolvedCount = incidents.filter((i) => i.status === 'resolved').length;

  const handleNoteSubmit = async (inc: Incident) => {
    const msg = (noteText[inc.id] || '').trim();
    if (!msg) return;
    setBusyId(inc.id);
    try {
      await onAddNote(inc, msg);
      setNoteText((prev) => ({ ...prev, [inc.id]: '' }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Incidents</h1>
          <p className="text-sm text-slate-600 tabular-nums">
            {activeCount} active &middot; {resolvedCount} resolved
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(['all', 'active', 'resolved'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                filter === tab ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {visibleIncidents.length === 0 ? (
        <div className="border border-slate-200 bg-white rounded-xl p-12 text-center">
          <ShieldAlert className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h2 className="font-display text-base font-semibold text-slate-900 mb-1">
            No {filter === 'all' ? '' : `${filter} `}incidents
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            Incidents are created automatically when a monitor exceeds its consecutive failure threshold and resolve when checks recover.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleIncidents.map((inc) => (
            <div key={inc.id} className="border border-slate-200 bg-white rounded-xl p-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-100">
                <div>
                  <div className="flex flex-wrap items-center gap-3 mb-1">
                    <h2 className="font-display text-base font-semibold text-slate-900">
                      {inc.monitorName}
                    </h2>
                    <StatusText status={inc.status} />
                  </div>
                  <p className="text-sm text-slate-700">{inc.reason}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-2 tabular-nums">
                    <span>Started: {inc.startedAt ? inc.startedAt.toLocaleString() : '—'}</span>
                    <span aria-hidden="true">&middot;</span>
                    <span>
                      Recovered: {inc.resolvedAt ? inc.resolvedAt.toLocaleString() : 'In progress'}
                    </span>
                    <span aria-hidden="true">&middot;</span>
                    <span>Duration: {formatDuration(inc.durationSeconds)}</span>
                  </div>
                </div>

                {inc.status === 'active' && (
                  <button
                    type="button"
                    disabled={busyId === inc.id}
                    onClick={async () => {
                      setBusyId(inc.id);
                      try {
                        await onResolveIncident(inc);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Mark Resolved</span>
                  </button>
                )}
              </div>

              {/* Incident Timeline */}
              <div className="pt-4 space-y-2.5">
                <div className="text-xs font-medium text-slate-500">Incident Event Timeline</div>
                <ul className="space-y-2">
                  {inc.events.map((ev, idx) => (
                    <li key={idx} className="flex items-start justify-between gap-4 text-xs">
                      <div className="text-slate-700">
                        <span className="font-medium capitalize text-slate-900">{ev.type}:</span>{' '}
                        {ev.message}
                      </div>
                      <span className="font-mono text-slate-400 whitespace-nowrap shrink-0 tabular-nums">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </span>
                    </li>
                  ))}
                </ul>

                {inc.status === 'active' && (
                  <div className="pt-3 flex items-center gap-2">
                    <input
                      type="text"
                      maxLength={240}
                      value={noteText[inc.id] || ''}
                      onChange={(e) => setNoteText((prev) => ({ ...prev, [inc.id]: e.target.value }))}
                      placeholder="Add investigation note to incident timeline..."
                      className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      disabled={busyId === inc.id || !(noteText[inc.id] || '').trim()}
                      onClick={() => handleNoteSubmit(inc)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                    >
                      <MessageSquarePlus className="w-3.5 h-3.5" />
                      <span>Add Update</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
