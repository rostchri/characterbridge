/**
 * HTTP client for the Elixir Voice Bridge (TTS/STT coordination).
 * @module elixir-client
 */

import { request } from 'undici';
import { log } from './logger.js';

/**
 * @typedef {object} ElixirClientHandle
 * @property {(text: string, voiceId: string, room: string) => Promise<void>} requestTTS
 * @property {(room: string) => Promise<void>} stopTTS
 * @property {(callback: (result: object) => void) => void} onSTTResult
 */

/**
 * Create an Elixir Voice Bridge HTTP client.
 * @param {object} opts
 * @param {string} opts.baseUrl - Elixir Voice Bridge base URL
 * @returns {ElixirClientHandle}
 */
export function createElixirClient({ baseUrl }) {
  /** @type {((result: object) => void)|null} */
  let sttCallback = null;

  /**
   * Request TTS synthesis and playback.
   * @param {string} text - Text to synthesize
   * @param {string} voiceId - Voice identifier
   * @param {string} room - LiveKit room for audio output
   */
  async function requestTTS(text, voiceId, room) {
    if (!text || !voiceId) {
      log('warn', 'elixir: requestTTS called with missing params', { text: !!text, voiceId: !!voiceId });
      return;
    }

    try {
      const { statusCode, body } = await request(`${baseUrl}/api/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, voice_id: voiceId, room }),
        maxRedirections: 0,
      });

      const responseText = await body.text();
      if (statusCode >= 400) {
        log('error', 'elixir: TTS request failed', { statusCode, response: responseText });
      } else {
        log('info', 'elixir: TTS requested', { voiceId, room, textLen: text.length });
      }
    } catch (err) {
      log('error', 'elixir: TTS request error', { error: err.message });
    }
  }

  /**
   * Stop ongoing TTS playback in a room.
   * @param {string} room - LiveKit room name
   */
  async function stopTTS(room) {
    try {
      const { statusCode, body } = await request(`${baseUrl}/api/tts/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ room }),
        maxRedirections: 0,
      });
      await body.text();
      if (statusCode >= 400) {
        log('error', 'elixir: stopTTS failed', { statusCode });
      } else {
        log('info', 'elixir: TTS stopped', { room });
      }
    } catch (err) {
      log('error', 'elixir: stopTTS error', { error: err.message });
    }
  }

  /**
   * Register a callback for STT results received from Elixir.
   * The REST API module should call the returned handler when it receives
   * STT webhook POSTs from Elixir.
   * @param {(result: object) => void} callback
   */
  function onSTTResult(callback) {
    sttCallback = callback;
  }

  /**
   * Invoke the registered STT callback (called by the REST API webhook endpoint).
   * @param {object} result - STT result payload
   */
  function handleSTTResult(result) {
    if (sttCallback) {
      sttCallback(result);
    } else {
      log('warn', 'elixir: STT result received but no callback registered');
    }
  }

  return {
    requestTTS,
    stopTTS,
    onSTTResult,
    handleSTTResult,
  };
}
