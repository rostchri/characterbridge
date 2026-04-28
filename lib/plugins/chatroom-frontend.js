/**
 * chatroom-frontend.js — CharacterBridge: Generic WS Frontend Plugin
 * Copyright (c) 2026 Christian Rost <christian@rostonline.de>.
 * Licensed under the MIT License.
 *
 * Opens a WebSocket server endpoint (default port 8081) that downstream
 * frontend clients connect to. The plugin implements the frontend-manager
 * plugin interface so CharacterBridge can fan out packets to any connected
 * frontend client via the standard route/fanout mechanism.
 *
 * Auth: incoming connections must carry "Authorization: Bearer <secret>"
 * in the HTTP upgrade request headers. Mismatched or absent credentials
 * are rejected with HTTP 401 before the WS handshake completes.
 *
 * Heartbeat (Phoenix-style): server sends {"type":"ping"} every 30 s.
 * Client must reply {"type":"pong"} within 90 s or the connection is closed.
 *
 * Bidirectional packets
 * ─────────────────────
 * Outbound (Bridge → Frontend client, via sendX methods):
 *   character_inventory, inventory_update, ai_reply, stream_chunk,
 *   stream_end, expression_update, avatar_update, typing_action
 *
 * Inbound (Frontend client → Bridge, forwarded to packetHandler):
 *   user_message { text, persona }
 *   command      { cmd, args }
 *   pong         (heartbeat reply)
 *
 * @module plugins/chatroom-frontend
 */

import { WebSocketServer } from 'ws';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 90_000;
const MAX_PAYLOAD_BYTES = 1 * 1024 * 1024; // 1 MB for frontend messages

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a chatroom frontend plugin instance.
 *
 * @param {object} opts
 * @param {number}   opts.port           - Port the WS server will listen on (default 8081)
 * @param {string}   opts.sharedSecret   - Shared secret for Bearer auth (required)
 * @param {object}   opts.logger         - Logger object with .log(level, msg, data?) method
 * @param {Function} [opts.packetHandler] - Optional callback invoked with inbound frontend
 *                                          packets: (packet: object) => void | Promise<void>.
 *                                          Wire this to the Bridge's inbound packet handler
 *                                          after calling init().
 * @returns {object} Plugin instance with init(), shutdown(), and send*() methods.
 */
export function createChatroomFrontendPlugin({ port = 8081, sharedSecret, logger, packetHandler }) {
  if (!sharedSecret) {
    throw new Error('[FrontendPlugin] sharedSecret is required');
  }

  /** @type {import('ws').WebSocketServer|null} */
  let wss = null;

  /** @type {NodeJS.Timeout|null} */
  let pingTimer = null;

  /** @type {Set<import('ws').WebSocket>} */
  const clients = new Set();

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  /**
   * Broadcast a JSON payload to all open clients.
   * @param {object} payload
   */
  function broadcast(payload) {
    const data = JSON.stringify(payload);
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(data);
      }
    }
  }

  /**
   * Send a JSON payload to all open clients (alias used by send* methods).
   * Returns the number of clients that received the message.
   * @param {object} payload
   * @returns {number}
   */
  function sendToClients(payload) {
    const data = JSON.stringify(payload);
    let sent = 0;
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(data);
        sent += 1;
      }
    }
    return sent;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Start the WebSocket server and begin accepting frontend client connections.
   * @returns {Promise<void>}
   */
  async function init() {
    if (wss) {
      logger.log('warn', '[FrontendPlugin] init() called while already running — ignoring');
      return;
    }

    await new Promise((resolve, reject) => {
      wss = new WebSocketServer({
        port,
        maxPayload: MAX_PAYLOAD_BYTES,
        // Perform auth during the HTTP upgrade handshake so unauthenticated
        // connections never complete the WS handshake at all.
        verifyClient({ req }, cb) {
          const authHeader = req.headers['authorization'] || '';
          const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
          if (token === sharedSecret) {
            cb(true);
          } else {
            logger.log('warn', '[FrontendPlugin] Rejected client — invalid or missing Bearer token', {
              ip: req.socket?.remoteAddress,
            });
            cb(false, 401, 'Unauthorized');
          }
        },
      });

      wss.once('listening', () => {
        logger.log('info', `[FrontendPlugin] WS server listening`, { port });
        resolve();
      });

      wss.once('error', (err) => {
        logger.log('error', '[FrontendPlugin] Server startup error', { error: err.message });
        reject(err);
      });
    });

    wss.on('connection', (ws, req) => {
      clients.add(ws);
      logger.log('info', '[FrontendPlugin] Frontend client connected', {
        ip: req.socket?.remoteAddress,
        totalClients: clients.size,
      });

      // Per-connection heartbeat state
      ws._lastPongAt = Date.now();
      ws._pongTimeoutId = null;

      ws.on('message', (rawMessage) => {
        let packet;
        try {
          packet = JSON.parse(
            typeof rawMessage === 'string' ? rawMessage : rawMessage.toString('utf8'),
          );
        } catch {
          logger.log('warn', '[FrontendPlugin] Dropping invalid JSON from frontend client');
          return;
        }

        // Heartbeat reply — update timestamp, clear pending timeout
        if (packet.type === 'pong') {
          ws._lastPongAt = Date.now();
          if (ws._pongTimeoutId) {
            clearTimeout(ws._pongTimeoutId);
            ws._pongTimeoutId = null;
          }
          return;
        }

        // Forward inbound packets (user_message, command) to the bridge
        if (typeof packetHandler === 'function') {
          Promise.resolve(packetHandler(packet)).catch((err) => {
            logger.log('error', '[FrontendPlugin] packetHandler threw', { error: err.message });
          });
        }
      });

      ws.on('close', () => {
        clients.delete(ws);
        if (ws._pongTimeoutId) clearTimeout(ws._pongTimeoutId);
        logger.log('info', '[FrontendPlugin] Frontend client disconnected', {
          totalClients: clients.size,
        });
      });

      ws.on('error', (err) => {
        logger.log('error', '[FrontendPlugin] Client WebSocket error', { error: err.message });
      });
    });

    wss.on('error', (err) => {
      logger.log('error', '[FrontendPlugin] WebSocket server error', { error: err.message });
    });

    // Phoenix-style ping — send every PING_INTERVAL_MS, enforce pong within PONG_TIMEOUT_MS
    pingTimer = setInterval(() => {
      const now = Date.now();
      for (const ws of clients) {
        if (ws.readyState !== ws.OPEN) continue;

        // Send ping packet
        ws.send(JSON.stringify({ type: 'ping' }));

        // Schedule pong-timeout check only if not already pending
        if (!ws._pongTimeoutId) {
          ws._pongTimeoutId = setTimeout(() => {
            const elapsed = now - ws._lastPongAt;
            if (elapsed >= PONG_TIMEOUT_MS) {
              logger.log('warn', '[FrontendPlugin] Frontend client pong timeout — terminating', {
                elapsedMs: elapsed,
              });
              ws.terminate();
            }
            ws._pongTimeoutId = null;
          }, PONG_TIMEOUT_MS);
          // unref() so the timer does not keep the process alive during tests
          ws._pongTimeoutId.unref?.();
        }
      }
    }, PING_INTERVAL_MS);

    pingTimer.unref?.();
  }

  /**
   * Stop the WebSocket server and close all client connections gracefully.
   * @returns {Promise<void>}
   */
  async function shutdown() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }

    for (const ws of clients) {
      if (ws._pongTimeoutId) clearTimeout(ws._pongTimeoutId);
      ws.close(1001, 'Server shutting down');
    }
    clients.clear();

    if (!wss) return;

    await new Promise((resolve) => {
      wss.close(() => {
        logger.log('info', '[FrontendPlugin] WS server closed');
        wss = null;
        resolve();
      });
    });
  }

  // -------------------------------------------------------------------------
  // Plugin interface — Bridge → Frontend (outbound)
  //
  // The frontend-manager fanout() calls methods by name:
  //   frontend[fnName](nativeChatId, ...args)
  //
  // This plugin broadcasts to all connected clients because a single WS
  // server can serve one logical "frontend room". The nativeChatId is
  // embedded in the outbound packet as `channel_id` for traceability.
  // -------------------------------------------------------------------------

  /**
   * Send a text reply to connected frontend clients.
   * Maps to fanout fnName "sendText".
   * @param {string} _channelId - Native chat/channel ID (informational)
   * @param {string} text
   */
  function sendText(_channelId, text) {
    sendToClients({ type: 'ai_reply', text, char_name: null });
  }

  /**
   * Forward a stream chunk to frontend clients.
   * Maps to fanout fnName "streamChunk".
   * @param {string} _channelId
   * @param {{ streamId: string, text: string, characterName: string|null }} chunk
   */
  function streamChunk(_channelId, chunk) {
    sendToClients({
      type: 'stream_chunk',
      stream_id: chunk.streamId,
      delta: chunk.text,
      char_name: chunk.characterName ?? null,
    });
  }

  /**
   * Signal end of a stream to frontend clients.
   * Maps to fanout fnName "streamEnd".
   * IMPORTANT: final_text is passed through as-is; null is preserved (not
   * converted to "") so the frontend can fall back to its buffered stream text.
   * @param {string} _channelId
   * @param {{ streamId: string, finalText: string|null, characterName: string|null }} payload
   */
  function streamEnd(_channelId, payload) {
    sendToClients({
      type: 'stream_end',
      stream_id: payload.streamId,
      final_text: payload.finalText,   // intentionally NOT ?? '' — null is valid!
      char_name: payload.characterName ?? null,
    });
  }

  /**
   * Send a character expression update.
   * Maps to fanout fnName "sendExpression".
   * @param {string} _channelId
   * @param {string} emotion
   * @param {string|null} imageb64
   * @param {string|null} charName
   */
  function sendExpression(_channelId, emotion, imageb64, charName) {
    sendToClients({
      type: 'expression_update',
      char_name: charName ?? null,
      emotion,
      image_b64: imageb64 ?? null,
    });
  }

  /**
   * Send a character avatar update.
   * Maps to fanout fnName "sendAvatarUpdate".
   * @param {string} _channelId
   * @param {string} charName
   * @param {string} imageb64
   */
  function sendAvatarUpdate(_channelId, charName, imageb64) {
    sendToClients({
      type: 'avatar_update',
      char_name: charName,
      image_b64: imageb64,
    });
  }

  /**
   * Send the full character + persona inventory to frontend clients.
   * Maps to fanout fnName "sendCharacterInventory".
   * @param {string} _channelId
   * @param {{ aiCharacter: object, personas: object[] }} inventory
   */
  function sendCharacterInventory(_channelId, inventory) {
    sendToClients({
      type: 'character_inventory',
      ai_character: inventory.aiCharacter ?? null,
      personas: inventory.personas ?? [],
    });
  }

  /**
   * Notify frontend clients that the inventory changed.
   * Maps to fanout fnName "sendInventoryUpdate".
   * @param {string} _channelId
   * @param {{ aiCharacter: object, personas: object[] }} inventory
   */
  function sendInventoryUpdate(_channelId, inventory) {
    sendToClients({
      type: 'inventory_update',
      ai_character: inventory.aiCharacter ?? null,
      personas: inventory.personas ?? [],
    });
  }

  /**
   * Send a typing indicator to frontend clients.
   * Maps to fanout fnName "sendTyping".
   * @param {string} _channelId
   * @param {string} charName
   * @param {boolean} active
   */
  function sendTyping(_channelId, charName = null, active = true) {
    sendToClients({
      type: 'typing_action',
      char_name: charName,
      active,
    });
  }

  /**
   * Send one or more images to frontend clients.
   * Maps to fanout fnName "sendImages".
   * @param {string} _channelId
   * @param {string[]} images - Base64-encoded images
   * @param {string|null} caption
   */
  function sendImages(_channelId, images, caption) {
    sendToClients({ type: 'send_images', images, caption: caption ?? null });
  }

  /**
   * Alias for sendImages — called when an image was generated (no placeholder).
   * Maps to fanout fnName "sendGeneratedImage".
   * @param {string} channelId
   * @param {string[]} images
   * @param {string|null} caption
   */
  function sendGeneratedImage(channelId, images, caption) {
    sendImages(channelId, images, caption);
  }

  /**
   * Send a recap of previous messages.
   * Maps to fanout fnName "sendRecap".
   * @param {string} _channelId
   * @param {object[]} entries
   */
  function sendRecap(_channelId, entries) {
    sendToClients({ type: 'recap', entries });
  }

  /**
   * Low-level: send an arbitrary raw packet to all connected clients.
   * Useful for bridge internals that don't fit a named send* method.
   * @param {object} packet
   */
  function sendRaw(packet) {
    broadcast(packet);
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  return {
    // Lifecycle
    init,
    shutdown,

    // Outbound (Bridge → Frontend)
    sendText,
    streamChunk,
    streamEnd,
    sendExpression,
    sendAvatarUpdate,
    sendCharacterInventory,
    sendInventoryUpdate,
    sendTyping,
    sendImages,
    sendGeneratedImage,
    sendRecap,
    sendRaw,

    // Introspection (useful for tests / health checks)
    get connectedClients() {
      return clients.size;
    },
  };
}
