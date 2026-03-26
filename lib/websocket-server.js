/**
 * WebSocket server for the SillyTavern CharacterBridge extension.
 * Accepts a single client connection authenticated via shared secret.
 * @module websocket-server
 */

import { WebSocketServer } from 'ws';
import { timingSafeEqual } from 'node:crypto';
import { log } from './logger.js';

const HEARTBEAT_INTERVAL = 30_000;
const AUTH_TIMEOUT_MS = 5_000;
const RATE_LIMIT_WINDOW_MS = 5 * 60_000; // 5 minutes
const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_COOLDOWN_MS = 60_000; // 60 seconds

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
    // Still do a comparison to avoid leaking length info via timing
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * @typedef {object} WSServerHandle
 * @property {import('ws').WebSocketServer} wss - The underlying WS server
 * @property {() => import('ws').WebSocket|null} getClient - Get the active client
 * @property {(packet: object) => void} safeSend - Send a JSON packet to the client
 * @property {() => void} close - Shut down the server
 */

/**
 * Create and start the WebSocket server.
 * @param {object} opts
 * @param {number} opts.port - Listen port
 * @param {string} opts.sharedSecret - Shared secret for auth
 * @param {(packet: object) => void} opts.onPacket - Callback for incoming JSON packets
 * @param {() => void} [opts.onClientConnected] - Called when a client connects
 * @param {() => void} [opts.onClientDisconnected] - Called when the client disconnects
 * @returns {WSServerHandle}
 */
export function createWSServer({ port, sharedSecret, onPacket, onClientConnected, onClientDisconnected }) {
  /** @type {import('ws').WebSocket|null} */
  let activeClient = null;
  let heartbeatTimer = null;

  /** Rate-limit state: IP -> { failures: number, timestamps: number[], cooldownUntil: number } */
  const authFailures = new Map();

  /**
   * Check if an IP is currently rate-limited.
   * @param {string} ip
   * @returns {boolean}
   */
  function isRateLimited(ip) {
    const entry = authFailures.get(ip);
    if (!entry) return false;
    if (entry.cooldownUntil && Date.now() < entry.cooldownUntil) return true;
    // Clean up expired timestamps
    const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.timestamps.length === 0) {
      authFailures.delete(ip);
      return false;
    }
    return false;
  }

  /**
   * Record a failed auth attempt for an IP.
   * @param {string} ip
   */
  function recordAuthFailure(ip) {
    let entry = authFailures.get(ip);
    if (!entry) {
      entry = { timestamps: [], cooldownUntil: 0 };
      authFailures.set(ip, entry);
    }
    entry.timestamps.push(Date.now());
    // Clean old entries
    const cutoff = Date.now() - RATE_LIMIT_WINDOW_MS;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.timestamps.length >= RATE_LIMIT_MAX_FAILURES) {
      entry.cooldownUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      log('warn', 'ws-server: rate limit triggered', { ip });
    }
  }

  const wss = new WebSocketServer({ port });

  wss.on('listening', () => {
    log('info', 'ws-server: listening', { port });
  });

  wss.on('connection', (ws, req) => {
    const ip = req.socket.remoteAddress;

    // Rate-limit check
    if (isRateLimited(ip)) {
      log('warn', 'ws-server: rate limited', { ip });
      ws.close(4003, 'Rate limited');
      return;
    }

    // Auth via first WebSocket frame
    let authenticated = false;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        log('warn', 'ws-server: auth timeout', { ip });
        try { ws.send(JSON.stringify({ type: 'auth_failed' })); } catch {}
        ws.close(4001, 'Auth timeout');
      }
    }, AUTH_TIMEOUT_MS);

    const messageHandler = (raw) => {
      if (authenticated) {
        // Normal packet processing
        try {
          const packet = JSON.parse(raw.toString());
          onPacket(packet);
        } catch (err) {
          log('warn', 'ws-server: invalid JSON from client', { error: err.message });
        }
        return;
      }

      // Expecting auth frame
      clearTimeout(authTimer);
      try {
        const packet = JSON.parse(raw.toString());
        if (packet.type === 'auth' && safeCompare(packet.secret, sharedSecret)) {
          authenticated = true;

          // Only one active client allowed
          if (activeClient && activeClient.readyState === activeClient.OPEN) {
            log('warn', 'ws-server: rejecting second client');
            ws.close(4002, 'Already connected');
            return;
          }

          activeClient = ws;
          ws.isAlive = true;
          safeSend({ type: 'auth_ok' });
          log('info', 'ws-server: client authenticated', { ip });
          onClientConnected?.();
        } else {
          recordAuthFailure(ip);
          log('warn', 'ws-server: auth failed', { ip });
          try { ws.send(JSON.stringify({ type: 'auth_failed' })); } catch {}
          ws.close(4001, 'Unauthorized');
        }
      } catch {
        recordAuthFailure(ip);
        try { ws.send(JSON.stringify({ type: 'auth_failed' })); } catch {}
        ws.close(4001, 'Unauthorized');
      }
    };

    ws.on('message', messageHandler);

    // Heartbeat
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      log('info', 'ws-server: client disconnected');
      if (activeClient === ws) activeClient = null;
      if (authenticated) onClientDisconnected?.();
    });

    ws.on('error', (err) => {
      log('error', 'ws-server: client error', { error: err.message });
    });
  });

  // Heartbeat timer
  heartbeatTimer = setInterval(() => {
    if (activeClient) {
      if (!activeClient.isAlive) {
        log('warn', 'ws-server: heartbeat timeout, closing client');
        activeClient.terminate();
        activeClient = null;
        return;
      }
      activeClient.isAlive = false;
      activeClient.ping();
    }
  }, HEARTBEAT_INTERVAL);

  /**
   * Send a JSON packet to the active client. No-op if no client connected.
   * @param {object} packet
   */
  function safeSend(packet) {
    if (!activeClient || activeClient.readyState !== activeClient.OPEN) {
      log('debug', 'ws-server: safeSend skipped, no active client');
      return;
    }
    try {
      activeClient.send(JSON.stringify(packet));
    } catch (err) {
      log('error', 'ws-server: send failed', { error: err.message });
    }
  }

  function close() {
    clearInterval(heartbeatTimer);
    if (activeClient) {
      activeClient.close(1000, 'Server shutting down');
      activeClient = null;
    }
    wss.close();
    log('info', 'ws-server: closed');
  }

  return {
    wss,
    getClient: () => activeClient,
    safeSend,
    close,
  };
}
