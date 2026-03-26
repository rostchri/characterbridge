/**
 * LiveKit client — joins a room and sends/receives data channel messages.
 *
 * The livekit-server-sdk does not provide room participation (only server-side
 * management). This module uses the RoomServiceClient for room management and
 * a stub data-push approach via the server SDK's sendData API.
 *
 * @module livekit-client
 */

import { readFileSync } from 'node:fs';
import { RoomServiceClient } from 'livekit-server-sdk';
import { log } from './logger.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const VERSION = pkg.version;

const RECONNECT_DELAY = 5000;

/**
 * @typedef {object} LiveKitClientHandle
 * @property {() => Promise<void>} connect - Connect / join the room
 * @property {(payload: object) => Promise<void>} sendData - Send data to the room
 * @property {boolean} connected - Whether connected to LiveKit
 * @property {() => Promise<void>} disconnect - Leave the room
 */

/**
 * Create a LiveKit client that pushes data into a room via the server SDK.
 * @param {object} opts
 * @param {string} opts.url - LiveKit server URL
 * @param {string} opts.apiKey - API key
 * @param {string} opts.apiSecret - API secret
 * @param {string} opts.room - Room name
 * @param {(payload: object) => void} [opts.onData] - Callback for incoming data
 * @returns {LiveKitClientHandle}
 */
export function createLiveKitClient({ url, apiKey, apiSecret, room, onData }) {
  const roomService = new RoomServiceClient(url, apiKey, apiSecret);

  let connected = false;
  let reconnectTimer = null;
  let shouldConnect = false;

  /**
   * Ensure the room exists and mark as connected.
   */
  async function connect() {
    shouldConnect = true;
    try {
      // Create room if it doesn't exist (idempotent)
      await roomService.createRoom({ name: room, metadata: JSON.stringify({
        type: 'characterbridge',
        version: VERSION,
      })});
      connected = true;
      log('info', 'livekit: connected to room', { room, url });
    } catch (err) {
      connected = false;
      log('error', 'livekit: connection failed', { error: err.message, room });
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (!shouldConnect) return;
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      log('info', 'livekit: attempting reconnect');
      await connect();
    }, RECONNECT_DELAY);
  }

  /**
   * Send a JSON payload to all participants in the room via the server SDK.
   * @param {object} payload
   */
  async function sendData(payload) {
    if (!connected) {
      log('debug', 'livekit: sendData skipped, not connected');
      return;
    }

    try {
      const encoded = new TextEncoder().encode(JSON.stringify(payload));
      await roomService.sendData(room, encoded, /** reliable */ undefined, {
        topic: 'characterbridge',
      });
      log('debug', 'livekit: data sent', { type: payload.type });
    } catch (err) {
      log('error', 'livekit: sendData failed', { error: err.message });
      connected = false;
      scheduleReconnect();
    }
  }

  async function disconnect() {
    shouldConnect = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    connected = false;
    log('info', 'livekit: disconnected');
  }

  return {
    connect,
    sendData,
    get connected() { return connected; },
    disconnect,
  };
}
