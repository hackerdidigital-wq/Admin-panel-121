import { handleApiRequest } from './app.ts';
import { withSecurityHeaders } from './http.ts';
import { processDuePushCampaigns } from './routes/pushSystem.ts';
import type { WorkerEnv, WorkerExecutionContext } from './types.ts';

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx?: WorkerExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      return await handleApiRequest(request, env, ctx);
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status === 404 && !url.pathname.includes('.')) {
        // SPA history fallback
        const indexUrl = new URL('/index.html', url.origin);
        return withSecurityHeaders(await env.ASSETS.fetch(indexUrl.toString()));
      }
      return withSecurityHeaders(assetRes);
    }

    return new Response('Static ASSETS binding not configured.', { status: 404 });
  },

  async scheduled(
    _controller: { scheduledTime?: number; cron?: string },
    env: WorkerEnv,
    ctx?: WorkerExecutionContext
  ): Promise<void> {
    const work = processDuePushCampaigns(env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(work);
    } else {
      await work;
    }
  },
};
