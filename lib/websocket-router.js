/**
 * Packet router — translates SillyTavern extension protocol to LiveKit
 * data channel messages and Elixir TTS requests.
 * Ported from Discord-Connector server/websocket-router.js.
 * @module websocket-router
 */

import { log } from './logger.js';

const MAX_BUFFER_SIZE = 1_048_576; // 1 MB
const STREAM_TIMEOUT_MS = 60_000; // 60 seconds

/**
 * @typedef {object} RouterDeps
 * @property {import('./inventory-cache.js').InventoryCache} inventoryCache
 * @property {{ sendData: (payload: object) => Promise<void> }} livekitClient
 * @property {{ requestTTS: (text: string, voiceId: string, room: string) => Promise<void> }} elixirClient
 * @property {string} livekitRoom
 */

/**
 * Create a packet router.
 * @param {RouterDeps} deps
 * @returns {{ handlePacket: (packet: object) => Promise<void>, destroy: () => void }}
 */
export function createRouter({ inventoryCache, livekitClient, elixirClient, livekitRoom }) {
  /** Buffer for collecting stream chunks before TTS */
  let streamBuffer = '';
  let streamVoiceId = null;
  let streamTimeoutTimer = null;

  /**
   * Reset the stream buffer and clear the timeout.
   */
  function resetStreamBuffer() {
    streamBuffer = '';
    streamVoiceId = null;
    if (streamTimeoutTimer) {
      clearTimeout(streamTimeoutTimer);
      streamTimeoutTimer = null;
    }
  }

  /**
   * Restart the stream inactivity timeout.
   */
  function restartStreamTimeout() {
    if (streamTimeoutTimer) clearTimeout(streamTimeoutTimer);
    streamTimeoutTimer = setTimeout(() => {
      if (streamBuffer.length > 0) {
        log('warn', 'router: stream timeout, resetting buffer', {
          bufferSize: streamBuffer.length,
        });
        resetStreamBuffer();
      }
    }, STREAM_TIMEOUT_MS);
  }

  /**
   * Route an incoming packet from the ST extension.
   * @param {object} packet - JSON packet with at least a `type` field
   */
  async function handlePacket(packet) {
    if (!packet || typeof packet.type !== 'string') {
      log('warn', 'router: packet missing type field', { packet });
      return;
    }

    log('debug', 'router: received packet', { type: packet.type });

    try {
      switch (packet.type) {
        case 'character_inventory':
          inventoryCache.update({
            bots: packet.bots,
            personas: packet.personas,
            metadata: packet.metadata,
          });
          break;

        case 'stream_chunk': {
          const chunkText = packet.delta ?? '';
          streamBuffer += chunkText;
          if (packet.voiceId) streamVoiceId = packet.voiceId;

          // Check buffer size limit
          if (streamBuffer.length > MAX_BUFFER_SIZE) {
            log('warn', 'router: stream buffer exceeded max size, resetting', {
              size: streamBuffer.length,
              maxSize: MAX_BUFFER_SIZE,
            });
            resetStreamBuffer();
          } else {
            restartStreamTimeout();
          }

          await livekitClient.sendData({
            type: 'stream_delta',
            text: chunkText,
            character: packet.charName,
          });
          break;
        }

        case 'stream_end': {
          const finalText = packet.finalText || streamBuffer;
          const voiceId = streamVoiceId || packet.voiceId;
          resetStreamBuffer();

          await livekitClient.sendData({
            type: 'stream_end',
            character: packet.charName,
          });

          if (finalText && voiceId) {
            await elixirClient.requestTTS(finalText, voiceId, livekitRoom);
          }
          break;
        }

        case 'ai_reply':
          await livekitClient.sendData({
            type: 'chat_message',
            text: packet.text,
            character: packet.charName,
          });
          break;

        case 'expression_update':
          await livekitClient.sendData({
            type: 'expression',
            expression: packet.emotion,
            character: packet.charName,
          });
          break;

        case 'typing_action':
          await livekitClient.sendData({
            type: 'typing',
            active: packet.active ?? true,
            character: packet.charName,
          });
          break;

        default:
          log('warn', 'router: unknown packet type', { type: packet.type });
      }
    } catch (err) {
      log('error', 'router: error handling packet', {
        type: packet.type,
        error: err.message,
      });
    }
  }

  /**
   * Clean up timers.
   */
  function destroy() {
    if (streamTimeoutTimer) {
      clearTimeout(streamTimeoutTimer);
      streamTimeoutTimer = null;
    }
  }

  return { handlePacket, destroy };
}
