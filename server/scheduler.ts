import {
  dispatchAlertsForTransition,
  dispatchSubscriberAlertsForMonitorTransition,
  type AlertDispatchOptions,
} from './alertDispatcher.ts';
import { getAppConfig } from './config.ts';
import { PgPulseMonitorStore } from './db/pgRepository.ts';
import type { SchedulerRunRecord, PulseMonitorStore } from './db/types.ts';
import { executeHttpCheck, runBoundedBatch } from './monitorEngine.ts';

export type SchedulerRunSummary = SchedulerRunRecord;

export class MonitorScheduler {
  private isRunning = false;
  private lastRunStartedAtMs = 0;
  private defaultStore: PulseMonitorStore;

  constructor(store?: PulseMonitorStore) {
    this.defaultStore = store || new PgPulseMonitorStore();
  }

  public async runDueChecks(
    trigger: 'cron' | 'manual' | 'internal',
    options: {
      forceAll?: boolean;
      ownerId?: string;
      allowLoopbackInTest?: boolean;
      store?: PulseMonitorStore;
      dispatchOptions?: AlertDispatchOptions;
    } = {},
  ): Promise<SchedulerRunSummary> {
    const store = options.store || this.defaultStore;
    const startedAtMs = Date.now();
    const startedAtIso = new Date(startedAtMs).toISOString();
    const runId = `run_${startedAtMs}_${Math.random().toString(36).slice(2, 7)}`;

    if (!store.isConfigured()) {
      return {
        runId,
        trigger,
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        dueCount: 0,
        checkedCount: 0,
        successCount: 0,
        failureCount: 0,
        skippedOverlap: false,
        status: 'skipped',
      };
    }

    // In-process overlap and rapid-duplicate protection
    if (this.isRunning || (!options.forceAll && startedAtMs - this.lastRunStartedAtMs < 15_000)) {
      const skipped: SchedulerRunSummary = {
        runId,
        trigger,
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        dueCount: 0,
        checkedCount: 0,
        successCount: 0,
        failureCount: 0,
        skippedOverlap: true,
        status: 'skipped',
      };
      await store.recordSchedulerRunStart(skipped).catch(() => undefined);
      return skipped;
    }

    // Cross-process / restart-safe PostgreSQL advisory lock
    const lock = await store.tryAcquireSchedulerLock();
    if (!lock.acquired) {
      const skipped: SchedulerRunSummary = {
        runId,
        trigger,
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        dueCount: 0,
        checkedCount: 0,
        successCount: 0,
        failureCount: 0,
        skippedOverlap: true,
        status: 'skipped',
      };
      await store.recordSchedulerRunStart(skipped).catch(() => undefined);
      return skipped;
    }

    this.isRunning = true;
    this.lastRunStartedAtMs = startedAtMs;

    const initialRun: SchedulerRunSummary = {
      runId,
      trigger,
      startedAt: startedAtIso,
      finishedAt: null,
      dueCount: 0,
      checkedCount: 0,
      successCount: 0,
      failureCount: 0,
      skippedOverlap: false,
      status: 'running',
    };
    await store.recordSchedulerRunStart(initialRun).catch(() => undefined);

    try {
      const config = getAppConfig();
      const dueMonitors = await store.listDueMonitors({
        forceAll: Boolean(options.forceAll),
        ownerId: options.ownerId,
      });

      let successCount = 0;
      let failureCount = 0;
      const urlOpts: AlertDispatchOptions = {
        allowLoopbackInTest: Boolean(options.allowLoopbackInTest),
        ...options.dispatchOptions,
      };

      const settled = await runBoundedBatch(dueMonitors, config.monitorConcurrency, async (mon) => {
        const result = await executeHttpCheck(
          {
            url: mon.url,
            method: mon.method,
            expectedStatusCodes: mon.expectedStatusCodes,
            customHeaders: mon.customHeaders,
          },
          urlOpts,
        );

        const recorded = await store.recordMonitorCheckTransaction(mon.id, mon.ownerId, result);
        if (result.success) {
          successCount++;
        } else {
          failureCount++;
        }

        if (recorded?.openedIncident) {
          const reason = result.errorMessage || result.errorCategory;
          await Promise.all([
            dispatchAlertsForTransition(
              {
                ownerId: mon.ownerId,
                incidentId: recorded.incidentId,
                eventType: 'down',
                monitorName: mon.name,
                monitorUrl: mon.url,
                reason,
                durationSeconds: null,
              },
              store,
              urlOpts,
            ).catch(() => undefined),
            dispatchSubscriberAlertsForMonitorTransition(
              {
                monitorId: mon.id,
                incidentId: recorded.incidentId,
                eventType: 'down',
                monitorName: mon.name,
                reason,
                durationSeconds: null,
              },
              store,
              urlOpts,
            ).catch(() => undefined),
          ]);
        } else if (recorded?.resolvedIncident) {
          const reason = `Recovered with HTTP ${result.statusCode ?? 'OK'} in ${result.responseTimeMs} ms.`;
          await Promise.all([
            dispatchAlertsForTransition(
              {
                ownerId: mon.ownerId,
                incidentId: recorded.incidentId,
                eventType: 'recovery',
                monitorName: mon.name,
                monitorUrl: mon.url,
                reason,
                durationSeconds: recorded.durationSeconds,
              },
              store,
              urlOpts,
            ).catch(() => undefined),
            dispatchSubscriberAlertsForMonitorTransition(
              {
                monitorId: mon.id,
                incidentId: recorded.incidentId,
                eventType: 'recovery',
                monitorName: mon.name,
                reason,
                durationSeconds: recorded.durationSeconds,
              },
              store,
              urlOpts,
            ).catch(() => undefined),
          ]);
        }

        return result;
      });

      const summary: SchedulerRunSummary = {
        runId,
        trigger,
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        dueCount: dueMonitors.length,
        checkedCount: settled.filter((r) => r.status === 'fulfilled').length,
        successCount,
        failureCount,
        skippedOverlap: false,
        status: 'completed',
      };
      await store.recordSchedulerRunFinish(summary).catch(() => undefined);
      return summary;
    } catch (err) {
      const failedSummary: SchedulerRunSummary = {
        runId,
        trigger,
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        dueCount: 0,
        checkedCount: 0,
        successCount: 0,
        failureCount: 0,
        skippedOverlap: false,
        status: 'failed',
      };
      await store.recordSchedulerRunFinish(failedSummary).catch(() => undefined);
      throw err;
    } finally {
      this.isRunning = false;
      await lock.release().catch(() => undefined);
    }
  }
}

export const monitorScheduler = new MonitorScheduler();
