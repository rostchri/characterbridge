/**
 * websocket.js — CharacterBridge: SillyTavern WebSocket Endpoint
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Hosts the SillyTavern extension WebSocket endpoint and fans out inbound
 * packets to any enabled frontend plugins registered via frontend-manager.js.
 *
 * Discord-specific code (Discord.js, slash commands, ringbuffers, autocomplete)
 * has been removed. The class is generic — any frontend plugin can register
 * itself via registerFrontend().
 * @module websocket
 */

import { WebSocketServer } from 'ws';
import { log } from './logger.js';
import {
  fanout,
  addRoute,
  clearRoutes,
  resolveConversationId,
  getRoutes,
  getFrontend,
  parseRoute,
  getRegisteredPlatforms,
} from './frontend-manager.js';
import { handleBridgePacket } from './websocket-router.js';
import {
  load as loadPersonaMap,
  getPersonaForUser,
  setPersonaForUser,
  setDefaultPersonaName,
  getDefaultPersonaName,
  setCrossRelayEnabled,
  isCrossRelayEnabled,
} from './persona-map.js';
import { clearAllQueues } from './queue.js';

const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PAYLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Create the SillyTavern WebSocket bridge server.
 *
 * @param {object} opts
 * @param {number}   opts.port         - Port to listen on
 * @param {string}   [opts.sharedSecret] - Optional shared secret; if provided,
 *                                          the first message must be { type: 'auth', secret }
 * @param {object[]} [opts.pluginLoaders] - Array of plugin loader instances to start
 * @returns {{ close: () => void, getSillyTavernClient: () => import('ws').WebSocket|null }}
 */
export function createWebSocketBridge({ port, sharedSecret, pluginLoaders = [] }) {
  loadPersonaMap();

  // Start plugin loaders (e.g. a future LiveKit plugin)
  for (const loader of pluginLoaders) {
    loader.start().catch((err) => {
      log('error', `[Plugins] Failed to start plugin: ${err.message}`);
    });
  }

  let sillyTavernClient = null;
  const pendingImageMessages = {};
  const cancelledImageRequests = new Set();
  const timedOutImageRequests = new Set();
  const streamHandled = new Set();
  const streamReceived = new Set();

  /**
   * Send a JSON packet to the connected ST client. No-op if disconnected.
   * @param {object} payload
   */
  function sendToSillyTavern(payload) {
    if (!sillyTavernClient || sillyTavernClient.readyState !== sillyTavernClient.OPEN)
      return;
    sillyTavernClient.send(JSON.stringify(payload));
  }

  const wss = new WebSocketServer({ port, maxPayload: MAX_PAYLOAD_BYTES });
  log('info', `[Bridge] WebSocket server listening on port ${port}`);

  // Heartbeat to detect dead connections
  const heartbeatTimer = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.isAlive) {
        log('warn', '[Bridge] Heartbeat timeout — terminating dead connection');
        return ws.terminate();
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('connection', (ws) => {
    // Only one active ST client at a time
    if (sillyTavernClient && sillyTavernClient.readyState === sillyTavernClient.OPEN) {
      log('warn', '[Bridge] New ST connection while one is active — closing previous.');
      sillyTavernClient.close(1008, 'Replaced by new connection');
    }
    sillyTavernClient = ws;
    ws.isAlive = true;
    log('info', '[Bridge] SillyTavern connected');

    // Send bridge_config so the extension knows what platforms are available
    const registeredPlatforms = getRegisteredPlatforms();
    const pluginStatus = Object.fromEntries(
      [...registeredPlatforms].map((p) => [p, 'active']),
    );

    ws.send(
      JSON.stringify({
        type: 'bridge_config',
        plugins: pluginStatus,
      }),
    );

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', async (message) => {
      let data;
      try {
        data = JSON.parse(
          typeof message === 'string' ? message : message.toString('utf8'),
        );
      } catch (err) {
        log('warn', `[Bridge] Dropping invalid JSON packet: ${err.message}`);
        return;
      }

      await handleBridgePacket(data, {
        ws,
        fanout,
        getRoutes,
        getFrontend,
        parseRoute,
        streamHandled,
        streamReceived,
        pendingImageMessages,
        cancelledImageRequests,
        timedOutImageRequests,
        setPersonaForUser,
        setCurrentPersonaName: setDefaultPersonaName,
        setCrossRelayEnabled,
        log,
      });
    });

    ws.on('close', () => {
      sillyTavernClient = null;
      setDefaultPersonaName(null);
      setCrossRelayEnabled(true);
      clearRoutes();
      clearAllQueues();

      streamHandled.clear();
      streamReceived.clear();

      for (const key of Object.keys(pendingImageMessages)) {
        delete pendingImageMessages[key];
      }
      cancelledImageRequests.clear();
      timedOutImageRequests.clear();

      log('info', '[Bridge] SillyTavern disconnected — routes and queues cleared');
    });

    ws.on('error', (err) => {
      log('error', `[Bridge] WebSocket error: ${err.message}`);
    });
  });

  wss.on('error', (err) => {
    log('error', `[Bridge] Server error: ${err.message}`);
  });

  function close() {
    clearInterval(heartbeatTimer);
    wss.close();
    log('info', '[Bridge] WebSocket server closed');
  }

  return {
    close,
    getSillyTavernClient: () => sillyTavernClient,
    sendToSillyTavern,
    // Expose for cross-relay / plugin-loader use
    fanout,
    addRoute,
    resolveConversationId,
    getPersonaForUser,
    isCrossRelayEnabled,
    getDefaultPersonaName,
  };
}
