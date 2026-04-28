/**
 * CharacterBridge — Entry point.
 * Wires all components together and handles graceful shutdown.
 */

import { createWSServer } from './lib/websocket-server.js';
import { createRouter } from './lib/websocket-router.js';
import { createLiveKitClient } from './lib/livekit-client.js';
import { createRestAPI } from './lib/rest-api.js';
import { createElixirClient } from './lib/elixir-client.js';
import { InventoryCache } from './lib/inventory-cache.js';
import { PersonaMap } from './lib/persona-map.js';
import { loadConfig } from './lib/config.js';
import { log } from './lib/logger.js';
import { createChatroomFrontendPlugin } from './lib/plugins/chatroom-frontend.js';

// --- Load config (will throw on missing required vars) ---
let config;
try {
  config = loadConfig();
} catch (err) {
  log('error', 'Failed to load configuration', { error: err.message });
  process.exit(1);
}

// --- Shared state ---
const inventory = new InventoryCache();
const personaMap = new PersonaMap();

// --- Elixir client ---
const elixirClient = createElixirClient({ baseUrl: config.elixirUrl });

// --- LiveKit client ---
const livekitClient = createLiveKitClient({
  url: config.livekitUrl,
  apiKey: config.livekitApiKey,
  apiSecret: config.livekitApiSecret,
  room: config.livekitRoom,
  onData: (payload) => {
    // Data from LiveKit room (user text, commands) → forward to ST
    log('debug', 'livekit→ST: data received', { type: payload?.type });
    if (payload?.type === 'user_message') {
      wsServer.safeSend({
        type: 'user_input',
        data: {
          text: payload.text,
          participant: payload.participant,
          persona: personaMap.getPersona(payload.participant),
        },
      });
    } else if (payload?.type === 'set_persona') {
      personaMap.setMapping(payload.participant, payload.persona);
    } else if (payload?.type === 'remove_persona') {
      personaMap.removeMapping(payload.participant);
    }
  },
});

// --- Packet router ---
const router = createRouter({
  inventoryCache: inventory,
  livekitClient,
  elixirClient,
  livekitRoom: config.livekitRoom,
});

// --- WebSocket server (ST extension) ---
const wsServer = createWSServer({
  port: config.wsPort,
  sharedSecret: config.sharedSecret,
  onPacket: (packet) => router.handlePacket(packet),
  onClientConnected: () => log('info', 'ST extension connected'),
  onClientDisconnected: () => log('info', 'ST extension disconnected'),
});

// --- STT result handler ---
elixirClient.onSTTResult((result) => {
  log('info', 'STT result → ST', { text: result?.text?.substring(0, 50) });
  wsServer.safeSend({
    type: 'stt_result',
    data: result,
  });
});

// --- REST API ---
const restAPI = createRestAPI({
  inventoryCache: inventory,
  wsServer,
  livekitClient,
  elixirClient,
  sharedSecret: config.sharedSecret,
});

const httpServer = restAPI.start(config.httpPort);

// --- Connect to LiveKit ---
livekitClient.connect().catch((err) => {
  log('error', 'Initial LiveKit connection failed', { error: err.message });
});

// ---------------------------------------------------------------------------
// Optional: Chatroom frontend plugin
//
// Activated when both CHATROOM_FRONTEND_PORT and CHATROOM_FRONTEND_SHARED_SECRET
// are set. Opens a WS server on the given port so downstream frontend clients
// (e.g. an Elixir adapter) can connect and receive bridge packets in real time.
//
// Inbound packets from the frontend client (user_message, command) are forwarded
// to the same onPacket handler as ST extension packets.
// ---------------------------------------------------------------------------

/** @type {ReturnType<typeof createChatroomFrontendPlugin>|null} */
let chatroomPlugin = null;

const chatroomPort = parseInt(process.env.CHATROOM_FRONTEND_PORT, 10);
const chatroomSecret = process.env.CHATROOM_FRONTEND_SHARED_SECRET;

if (chatroomPort && chatroomSecret) {
  chatroomPlugin = createChatroomFrontendPlugin({
    port: chatroomPort,
    sharedSecret: chatroomSecret,
    logger: { log },
    packetHandler: (packet) => router.handlePacket(packet),
  });

  chatroomPlugin.init().catch((err) => {
    log('error', 'Failed to start chatroom frontend plugin', { error: err.message });
  });
} else {
  log('info', 'Chatroom frontend plugin disabled (CHATROOM_FRONTEND_PORT / CHATROOM_FRONTEND_SHARED_SECRET not set)');
}

// --- Graceful shutdown ---
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', `Shutting down on ${signal}`);

  try {
    wsServer.close();
    await livekitClient.disconnect();
    httpServer.close();
    if (chatroomPlugin) await chatroomPlugin.shutdown();
    log('info', 'Shutdown complete');
  } catch (err) {
    log('error', 'Error during shutdown', { error: err.message });
  }

  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

log('info', 'CharacterBridge started', {
  wsPort: config.wsPort,
  httpPort: config.httpPort,
  livekitRoom: config.livekitRoom,
});
