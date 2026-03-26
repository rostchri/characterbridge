/**
 * WebSocket server for the SillyTavern CharacterBridge extension.
 * Accepts a single client connection authenticated via shared secret.
 * @module websocket-server
 */

import { WebSocketServer } from 'ws';
import { URL } from 'node:url';
import { log } from './logger.js';

const HEARTBEAT_INTERVAL = 30_000;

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

  const wss = new WebSocketServer({ port });

  wss.on('listening', () => {
    log('info', 'ws-server: listening', { port });
  });

  wss.on('connection', (ws, req) => {
    // Authenticate via query parameter
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      const token = url.searchParams.get('token');
      if (token !== sharedSecret) {
        log('warn', 'ws-server: auth failed', { ip: req.socket.remoteAddress });
        ws.close(4001, 'Unauthorized');
        return;
      }
    } catch {
      ws.close(4001, 'Unauthorized');
      return;
    }

    // Only one active client allowed
    if (activeClient && activeClient.readyState === activeClient.OPEN) {
      log('warn', 'ws-server: rejecting second client');
      ws.close(4002, 'Already connected');
      return;
    }

    activeClient = ws;
    ws.isAlive = true;
    log('info', 'ws-server: client connected', { ip: req.socket.remoteAddress });
    onClientConnected?.();

    // Heartbeat
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const packet = JSON.parse(raw.toString());
        onPacket(packet);
      } catch (err) {
        log('warn', 'ws-server: invalid JSON from client', { error: err.message });
      }
    });

    ws.on('close', () => {
      log('info', 'ws-server: client disconnected');
      if (activeClient === ws) activeClient = null;
      onClientDisconnected?.();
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
