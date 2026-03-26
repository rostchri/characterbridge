/**
 * Express REST API for health checks, character inventory, and webhooks.
 * @module rest-api
 */

import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { log } from './logger.js';

const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 100;

/**
 * Compare two strings in constant time.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeCompare(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * @typedef {object} RestAPIDeps
 * @property {import('./inventory-cache.js').InventoryCache} inventoryCache
 * @property {{ getClient: () => object|null }} wsServer
 * @property {{ connected: boolean }} livekitClient
 * @property {{ handleSTTResult: (result: object) => void }} elixirClient
 * @property {string} sharedSecret
 */

/**
 * Create and configure the Express REST API.
 * @param {RestAPIDeps} deps
 * @returns {{ app: import('express').Express, start: (port: number) => import('http').Server }}
 */
export function createRestAPI({ inventoryCache, wsServer, livekitClient, elixirClient, sharedSecret }) {
  const app = express();
  app.use(express.json());

  // --- Rate-limiting state ---
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const rateLimitMap = new Map();

  // Cleanup interval every 60s
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of rateLimitMap) {
      if (now >= entry.resetAt) rateLimitMap.delete(ip);
    }
  }, RATE_LIMIT_WINDOW_MS);
  cleanupInterval.unref();

  /**
   * Rate-limiting middleware (Issue #5).
   */
  function rateLimitMiddleware(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress;
    const now = Date.now();
    let entry = rateLimitMap.get(ip);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
      rateLimitMap.set(ip, entry);
    }

    entry.count++;
    if (entry.count > RATE_LIMIT_MAX_REQUESTS) {
      log('warn', 'rest-api: rate limited', { ip });
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    next();
  }

  /**
   * Auth middleware — validates Authorization: Bearer <sharedSecret>.
   */
  function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const token = authHeader.slice(7);
    if (!safeCompare(token, sharedSecret)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  }

  // Apply rate limiting to all routes
  app.use(rateLimitMiddleware);

  /**
   * GET /health — basic health check (no auth required)
   */
  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      stConnected: wsServer.getClient() !== null,
      livekitConnected: livekitClient.connected,
    });
  });

  /**
   * GET /api/characters — full character inventory
   */
  app.get('/api/characters', authMiddleware, (_req, res) => {
    res.json(inventoryCache.getAll());
  });

  /**
   * GET /api/status — detailed status information
   */
  app.get('/api/status', authMiddleware, (_req, res) => {
    res.json({
      stConnected: wsServer.getClient() !== null,
      livekitConnected: livekitClient.connected,
      inventory: {
        bots: inventoryCache.getAll().bots.length,
        personas: inventoryCache.getAll().personas.length,
      },
      uptime: process.uptime(),
    });
  });

  /**
   * POST /api/config — update bot configuration (e.g., voice IDs)
   */
  app.post('/api/config', authMiddleware, (req, res) => {
    const { botName, voiceId } = req.body || {};
    if (!botName) {
      res.status(400).json({ error: 'botName is required' });
      return;
    }

    const bot = inventoryCache.getBot(botName);
    if (!bot) {
      res.status(404).json({ error: `Bot "${botName}" not found` });
      return;
    }

    inventoryCache.applyDelta({ type: 'bot', name: botName, data: { voiceId } });
    log('info', 'rest-api: config updated', { botName, voiceId });
    res.json({ ok: true });
  });

  /**
   * POST /api/stt-result — webhook endpoint for Elixir STT results
   */
  app.post('/api/stt-result', authMiddleware, (req, res) => {
    const result = req.body;
    log('info', 'rest-api: STT result received', { text: result?.text?.substring(0, 50) });
    elixirClient.handleSTTResult(result);
    res.json({ ok: true });
  });

  /**
   * Start listening on the given port.
   * @param {number} port
   * @returns {import('http').Server}
   */
  function start(port) {
    return app.listen(port, () => {
      log('info', 'rest-api: listening', { port });
    });
  }

  return { app, start };
}
