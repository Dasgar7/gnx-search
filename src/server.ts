/**
 * GNX Search 1.0 routes.
 *
 * POST /v1/search { query, limit? } -> { answer, sources, parts }
 * GET  /v1/images  /v1/videos  /v1/audio  /health
 *
 * If GNX_SEARCH_KEY is set, every /v1 call needs it in the x-api-key header.
 */

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { audio, images, search, videos } from './engine.js';

const limitOf = (value: unknown, fallback: number) => {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(1, Math.min(Math.trunc(number), 25));
};

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: true });
  const key = (process.env.GNX_SEARCH_KEY || '').trim();

  const guard = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!key) return;
    const given = String(request.headers['x-api-key'] ?? (request.query as any)?.key ?? '');
    if (given !== key) return reply.code(401).send({ error: 'unauthorized' });
  };

  app.get('/health', async () => ({
    ok: true,
    service: 'gnx-search',
    version: '1.0.0',
    uptime: Math.round(process.uptime()),
  }));

  app.post('/v1/search', { preHandler: guard }, async (request, reply) => {
    const body = (request.body ?? {}) as { query?: unknown; limit?: unknown };
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) return reply.code(400).send({ error: 'query is required' });
    try {
      return await search(query, limitOf(body.limit, 8));
    } catch (err) {
      request.log.error(err);
      return reply.code(502).send({ error: 'search failed', answer: '', sources: [], parts: [] });
    }
  });

  app.get('/v1/images', { preHandler: guard }, async (request, reply) => {
    const query = String((request.query as any)?.q ?? '').trim();
    if (!query) return reply.code(400).send({ error: 'q is required' });
    try {
      return { query, images: await images(query, limitOf((request.query as any)?.limit, 12)) };
    } catch {
      return reply.code(502).send({ error: 'image search failed', query, images: [] });
    }
  });

  app.get('/v1/videos', { preHandler: guard }, async (request, reply) => {
    const query = String((request.query as any)?.q ?? '').trim();
    if (!query) return reply.code(400).send({ error: 'q is required' });
    try {
      return { query, videos: await videos(query, limitOf((request.query as any)?.limit, 12)) };
    } catch {
      return reply.code(502).send({ error: 'video search failed', query, videos: [] });
    }
  });

  app.get('/v1/audio', { preHandler: guard }, async (request, reply) => {
    const query = String((request.query as any)?.q ?? '').trim();
    if (!query) return reply.code(400).send({ error: 'q is required' });
    try {
      return { query, audio: await audio(query, limitOf((request.query as any)?.limit, 12)) };
    } catch {
      return reply.code(502).send({ error: 'audio search failed', query, audio: [] });
    }
  });

  return app;
}
