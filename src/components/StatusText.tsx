import { AlertCircle, CheckCircle2, Clock, PauseCircle, XCircle } from 'lucide-react';
import type { MonitorStatus } from '../types/pulsemonitor.ts';

interface StatusTextProps {
  status: MonitorStatus | 'active' | 'resolved';
  className?: string;
}

export function StatusText({ status, className = '' }: StatusTextProps) {
  switch (status) {
    case 'operational':
    case 'resolved':
      return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap ${className}`}>
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{status === 'resolved' ? 'Resolved' : 'Operational'}</span>
        </span>
      );
    case 'degraded':
      return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap ${className}`}>
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Degraded</span>
        </span>
      );
    case 'down':
    case 'active':
      return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap ${className}`}>
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{status === 'active' ? 'Active Outage' : 'Down'}</span>
        </span>
      );
    case 'paused':
      return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap ${className}`}>
          <PauseCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Paused</span>
        </span>
      );
    default:
      return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap ${className}`}>
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>Pending Check</span>
        </span>
      );
  }
}
