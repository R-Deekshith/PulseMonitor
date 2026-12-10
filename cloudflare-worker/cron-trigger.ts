export interface Env {
  BACKEND_URL: string;
  SCHEDULER_SECRET: string;
}

export default {
  async scheduled(
    controller: { scheduledTime: number; cron: string },
    env: Env,
    _ctx: { waitUntil: (promise: Promise<unknown>) => void },
  ): Promise<void> {
    if (!env.BACKEND_URL || !env.SCHEDULER_SECRET) {
      throw new Error('Missing BACKEND_URL or SCHEDULER_SECRET in Cloudflare Worker environment.');
    }

    const endpoint = `${env.BACKEND_URL.replace(/\/+$/, '')}/api/scheduler/run`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Scheduler-Secret': env.SCHEDULER_SECRET,
      },
      body: JSON.stringify({
        scheduledTime: new Date(controller.scheduledTime).toISOString(),
        cron: controller.cron,
      }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Scheduler call failed with HTTP ${response.status}: ${text}`);
    }
  },
};
