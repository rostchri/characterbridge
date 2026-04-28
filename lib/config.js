/**
 * Configuration module — reads all settings from environment variables.
 *
 * LiveKit and Elixir variables are not required here; they are loaded
 * by their respective plugin modules when those plugins are enabled.
 * @module config
 */

/**
 * @typedef {object} Config
 * @property {number} wsPort      - WebSocket port for ST extension
 * @property {string} sharedSecret - Optional shared secret for WS auth (empty = no auth)
 * @property {string} logLevel    - Log level (error|warn|info|debug)
 */

/**
 * Load and validate configuration from environment variables.
 * Throws on invalid values; missing optional vars use documented defaults.
 * @returns {Config}
 */
export function loadConfig() {
  const wsPort = parseInt(process.env.CB_WS_PORT, 10) || 2333;
  if (wsPort < 1 || wsPort > 65535) {
    throw new Error(`CB_WS_PORT must be a valid port number (1-65535), got: ${process.env.CB_WS_PORT}`);
  }

  return Object.freeze({
    wsPort,
    sharedSecret: process.env.CB_SHARED_SECRET || '',
    logLevel: process.env.LOG_LEVEL || 'info',
  });
}
