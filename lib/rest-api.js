/**
 * Express REST API for health checks, character inventory, and webhooks.
 * @module rest-api
 */

import express from 'express';
import { log } from './logger.js';

/**
 * @typedef {object} RestAPIDeps
 * @property {import('./inventory-cache.js').InventoryCache} inventoryCache
 * @property {{ getClient: () => object|null }} wsServer
 * @property {{ connected: boolean }} livekitClient
 * @property {{ handleSTTResult: (result: object) => void }} elixirClient
 */

/**
 * Create and configure the Express REST API.
 * @param {RestAPIDeps} deps
 * @returns {{ app: import('express').Express, start: (port: number) => import('http').Server }}
 */
export function createRestAPI({ inventoryCache, wsServer, livekitClient, elixirClient }) {
  const app = express();
  app.use(express.json());

  /**
   * GET /health — basic health check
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
  app.get('/api/characters', (_req, res) => {
    res.json(inventoryCache.getAll());
  });

  /**
   * GET /api/status — detailed status information
   */
  app.get('/api/status', (_req, res) => {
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
  app.post('/api/config', (req, res) => {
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
  app.post('/api/stt-result', (req, res) => {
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
