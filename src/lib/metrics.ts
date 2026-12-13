import type { Monitor, MonitorCheck } from '../types/pulsemonitor.ts';

export interface UptimeStats {
  totalChecks: number;
  successfulChecks: number;
  failedChecks: number;
  uptimePercent: number | null;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  p95LatencyMs: number | null;
  maxLatencyMs: number | null;
}

/**
 * Computes real uptime and latency metrics strictly from actual MonitorCheck records.
 * Formula: Uptime % = (Successful checks / Total valid checks) * 100
 * Never fabricates missing data; returns null when totalChecks === 0.
 */
export function calculateWindowStats(
  checks: MonitorCheck[],
  windowStartMs: number,
  windowEndMs: number = Date.now(),
): UptimeStats {
  const validChecks = checks.filter((c) => {
    const t = c.checkedAt.getTime();
    return t >= windowStartMs && t <= windowEndMs;
  });

  const totalChecks = validChecks.length;
  if (totalChecks === 0) {
    return {
      totalChecks: 0,
      successfulChecks: 0,
      failedChecks: 0,
      uptimePercent: null,
      avgLatencyMs: null,
      minLatencyMs: null,
      p95LatencyMs: null,
      maxLatencyMs: null,
    };
  }

  const successfulChecks = validChecks.filter((c) => c.success).length;
  const failedChecks = totalChecks - successfulChecks;
  const uptimePercent = Math.round((successfulChecks / totalChecks) * 10000) / 100;

  const latencies = validChecks
    .map((c) => c.responseTimeMs)
    .filter((ms) => typeof ms === 'number' && ms >= 0)
    .sort((a, b) => a - b);

  if (latencies.length === 0) {
    return {
      totalChecks,
      successfulChecks,
      failedChecks,
      uptimePercent,
      avgLatencyMs: null,
      minLatencyMs: null,
      p95LatencyMs: null,
      maxLatencyMs: null,
    };
  }

  const sum = latencies.reduce((acc, v) => acc + v, 0);
  const avgLatencyMs = Math.round(sum / latencies.length);
  const minLatencyMs = latencies[0];
  const maxLatencyMs = latencies[latencies.length - 1];
  const p95Index = Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95));
  const p95LatencyMs = latencies[p95Index];

  return {
    totalChecks,
    successfulChecks,
    failedChecks,
    uptimePercent,
    avgLatencyMs,
    minLatencyMs,
    p95LatencyMs,
    maxLatencyMs,
  };
}

export function calculateAggregateUptime(monitors: Monitor[]): {
  overallUptime: number | null;
  avgResponseTime: number | null;
} {
  let total = 0;
  let successful = 0;
  const latencies: number[] = [];

  for (const m of monitors) {
    total += m.totalChecks || 0;
    successful += m.successfulChecks || 0;
    if (typeof m.avgLatency24h === 'number' && m.avgLatency24h > 0) {
      latencies.push(m.avgLatency24h);
    } else if (typeof m.lastResponseTimeMs === 'number' && m.lastResponseTimeMs > 0) {
      latencies.push(m.lastResponseTimeMs);
    }
  }

  const overallUptime = total > 0 ? Math.round((successful / total) * 10000) / 100 : null;
  const avgResponseTime =
    latencies.length > 0
      ? Math.round(latencies.reduce((acc, v) => acc + v, 0) / latencies.length)
      : null;

  return { overallUptime, avgResponseTime };
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return 'Ongoing';
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatRelativeTime(date: Date | null): string {
  if (!date) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
