/**
 * Configuration module — reads all settings from environment variables.
 * @module config
 */

/**
 * @typedef {object} Config
 * @property {number} wsPort - WebSocket port for ST extension
 * @property {number} httpPort - REST API port
 * @property {string} sharedSecret - Shared secret for WS auth
 * @property {string} livekitUrl - LiveKit server URL
 * @property {string} livekitApiKey - LiveKit API key
 * @property {string} livekitApiSecret - LiveKit API secret
 * @property {string} livekitRoom - LiveKit room name
 * @property {string} elixirUrl - Elixir Voice Bridge URL
 * @property {string} logLevel - Log level (error|warn|info|debug)
 */

/**
 * Validated configuration object.
 * Throws on missing required environment variables.
 * @type {Config}
 */
function loadConfig() {
  const missing = [];

  const sharedSecret = process.env.CB_SHARED_SECRET;
  if (!sharedSecret) missing.push('CB_SHARED_SECRET');

  const livekitUrl = process.env.CB_LIVEKIT_URL;
  if (!livekitUrl) missing.push('CB_LIVEKIT_URL');

  const livekitApiKey = process.env.CB_LIVEKIT_API_KEY;
  if (!livekitApiKey) missing.push('CB_LIVEKIT_API_KEY');

  const livekitApiSecret = process.env.CB_LIVEKIT_API_SECRET;
  if (!livekitApiSecret) missing.push('CB_LIVEKIT_API_SECRET');

  const elixirUrl = process.env.CB_ELIXIR_URL;
  if (!elixirUrl) missing.push('CB_ELIXIR_URL');

  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  // Validate CB_ELIXIR_URL scheme
  if (!/^https?:\/\//i.test(elixirUrl)) {
    throw new Error('CB_ELIXIR_URL must start with http:// or https://');
  }

  return Object.freeze({
    wsPort: parseInt(process.env.CB_WS_PORT, 10) || 2333,
    httpPort: parseInt(process.env.CB_HTTP_PORT, 10) || 8080,
    sharedSecret,
    livekitUrl,
    livekitApiKey,
    livekitApiSecret,
    livekitRoom: process.env.CB_LIVEKIT_ROOM || 'characterbridge',
    elixirUrl,
    logLevel: process.env.LOG_LEVEL || 'info',
  });
}

export { loadConfig };
