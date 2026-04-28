/**
 * CharacterBridge — Entry point.
 *
 * Generic SillyTavern ↔ Frontend Bridge.
 * Loads config, starts the WebSocket server, and registers frontend plugins
 * via the plugin interface in lib/frontend-manager.js.
 *
 * LiveKit, Elixir, TTS/STT, and voicemode hooks are NOT wired here.
 * They will be added as separate plugin modules in follow-up issues.
 */

import { loadConfig } from './lib/config.js';
import { log } from './lib/logger.js';
import { createWebSocketBridge } from './lib/websocket.js';

// ---------------------------------------------------------------------------
// Load config (will throw + exit on missing required vars)
// ---------------------------------------------------------------------------

let config;
try {
  config = loadConfig();
} catch (err) {
  process.stderr.write(JSON.stringify({
    ts: new Date().toISOString(), level: 'error',
    msg: 'Failed to load configuration', error: err.message,
  }) + '\n');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Bootstrap WebSocket bridge
//
// Plugin loaders can be registered here once they exist, e.g.:
//   import { createLiveKitPlugin } from './lib/plugins/livekit-plugin.js';
//   const livekitPlugin = createLiveKitPlugin({ ... });
//   pluginLoaders.push(livekitPlugin);
// ---------------------------------------------------------------------------

const bridge = createWebSocketBridge({
  port: config.wsPort,
  sharedSecret: config.sharedSecret || undefined,
  pluginLoaders: [],
});

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', `[Bootstrap] Shutting down on ${signal}`);

  try {
    bridge.close();
    log('info', '[Bootstrap] Shutdown complete');
  } catch (err) {
    log('error', '[Bootstrap] Error during shutdown', { error: err.message });
  }

  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('uncaughtException', (err) => {
  log('error', '[Bootstrap] Uncaught exception', { error: err.message, stack: err.stack });
  shutdown('uncaughtException');
});

process.on('unhandledRejection', (reason) => {
  log('error', '[Bootstrap] Unhandled rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
  });
});

log('info', '[Bootstrap] CharacterBridge started', { wsPort: config.wsPort });
