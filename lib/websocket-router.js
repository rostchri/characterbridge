/**
 * Packet router — translates SillyTavern extension protocol to LiveKit
 * data channel messages and Elixir TTS requests.
 * Ported from Discord-Connector server/websocket-router.js.
 * @module websocket-router
 */

import { log } from './logger.js';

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
 * @returns {{ handlePacket: (packet: object) => Promise<void> }}
 */
export function createRouter({ inventoryCache, livekitClient, elixirClient, livekitRoom }) {
  /** Buffer for collecting stream chunks before TTS */
  let streamBuffer = '';
  let streamVoiceId = null;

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
          inventoryCache.update(packet.data);
          break;

        case 'stream_chunk':
          streamBuffer += packet.data?.text ?? '';
          if (packet.data?.voiceId) streamVoiceId = packet.data.voiceId;
          await livekitClient.sendData({
            type: 'stream_delta',
            text: packet.data?.text ?? '',
            character: packet.data?.character,
          });
          break;

        case 'stream_end': {
          const finalText = streamBuffer;
          const voiceId = streamVoiceId || packet.data?.voiceId;
          streamBuffer = '';
          streamVoiceId = null;

          await livekitClient.sendData({
            type: 'stream_end',
            character: packet.data?.character,
          });

          if (finalText && voiceId) {
            await elixirClient.requestTTS(finalText, voiceId, livekitRoom);
          }
          break;
        }

        case 'ai_reply':
          await livekitClient.sendData({
            type: 'chat_message',
            text: packet.data?.text,
            character: packet.data?.character,
          });
          break;

        case 'expression_update':
          await livekitClient.sendData({
            type: 'expression',
            expression: packet.data?.expression,
            character: packet.data?.character,
          });
          break;

        case 'typing_action':
          await livekitClient.sendData({
            type: 'typing',
            active: packet.data?.active ?? true,
            character: packet.data?.character,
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

  return { handlePacket };
}
