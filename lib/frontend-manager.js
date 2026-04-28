/**
 * frontend-manager.js — CharacterBridge: Frontend Route Manager
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Maintains frontend plugin registrations and route mappings between a unified
 * conversationId (used on the ST bridge wire protocol) and native platform
 * chat IDs (e.g. LiveKit room names, future platform IDs).
 *
 * Conversation links can be configured via the CB_CONVERSATION_LINKS_JSON env
 * var as a JSON array of objects:
 *   [{ "conversationId": "main", "livekitRoom": "my-room" }, ...]
 *
 * Plugin config (including circuit-breaker settings) can be supplied via
 * CB_PLUGIN_CONFIG_JSON env var:
 *   { "livekit": { "circuitBreaker": { "enabled": true, "failureThreshold": 5, "cooldownSeconds": 30 } } }
 * @module frontend-manager
 */

import { log } from './logger.js';

// ---------------------------------------------------------------------------
// Config helpers — read once at module load; re-reads are test-unfriendly.
// ---------------------------------------------------------------------------

let _conversationLinks = null;
let _pluginConfig = null;

function getConversationLinks() {
  if (_conversationLinks !== null) return _conversationLinks;
  try {
    _conversationLinks = JSON.parse(process.env.CB_CONVERSATION_LINKS_JSON || '[]');
  } catch {
    _conversationLinks = [];
  }
  return _conversationLinks;
}

function getPluginConfig() {
  if (_pluginConfig !== null) return _pluginConfig;
  try {
    _pluginConfig = JSON.parse(process.env.CB_PLUGIN_CONFIG_JSON || '{}');
  } catch {
    _pluginConfig = {};
  }
  return _pluginConfig;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** @type {Map<string, object>} platform -> frontend interface */
const frontends = new Map();

/** @type {Map<string, Set<string>>} conversationId -> Set<"platform:nativeChatId"> */
const routesByConversation = new Map();

/** @type {Map<string, { failures: number, openedAt: number, isOpen: boolean }>} */
const circuitStateByPlatform = new Map();

// ---------------------------------------------------------------------------
// Circuit Breaker
// ---------------------------------------------------------------------------

/**
 * @param {string} platform
 * @returns {{ enabled: boolean, failureThreshold: number, cooldownMs: number }}
 */
function getCircuitPolicy(platform) {
  const pluginCfg = getPluginConfig()[platform] || {};
  const breaker = pluginCfg.circuitBreaker || {};
  return {
    enabled: Boolean(breaker.enabled),
    failureThreshold: Number(breaker.failureThreshold || 5),
    cooldownMs: Number(breaker.cooldownSeconds ?? 30) * 1000,
  };
}

/**
 * @param {string} platform
 * @returns {{ failures: number, openedAt: number, isOpen: boolean }}
 */
function getCircuitState(platform) {
  if (!circuitStateByPlatform.has(platform)) {
    circuitStateByPlatform.set(platform, { failures: 0, openedAt: 0, isOpen: false });
  }
  return circuitStateByPlatform.get(platform);
}

/**
 * Returns true if a fanout attempt to the given platform is allowed.
 * @param {string} platform
 * @returns {boolean}
 */
export function canAttemptPlatform(platform) {
  const policy = getCircuitPolicy(platform);
  if (!policy.enabled) return true;

  const state = getCircuitState(platform);
  if (!state.isOpen) return true;

  if (Date.now() - state.openedAt >= policy.cooldownMs) {
    state.isOpen = false;
    state.failures = 0;
    return true;
  }

  return false;
}

/**
 * Record a failed fanout call for a platform.
 * @param {string} platform
 */
export function recordFailure(platform) {
  const policy = getCircuitPolicy(platform);
  if (!policy.enabled) return;

  const state = getCircuitState(platform);
  state.failures += 1;
  if (state.failures >= policy.failureThreshold) {
    state.isOpen = true;
    state.openedAt = Date.now();
    log(
      'warn',
      `[Frontends] Circuit opened for ${platform} after ${state.failures} failures. ` +
        `Cooldown: ${policy.cooldownMs / 1000}s`,
    );
  }
}

/**
 * Record a successful fanout call for a platform (resets circuit).
 * @param {string} platform
 */
export function recordSuccess(platform) {
  const state = getCircuitState(platform);
  state.failures = 0;
  state.isOpen = false;
  state.openedAt = 0;
}

// ---------------------------------------------------------------------------
// Route management
// ---------------------------------------------------------------------------

/**
 * Register a route mapping a conversationId to a native platform chat ID.
 * @param {string} conversationId
 * @param {string} platform
 * @param {string} nativeChatId
 */
export function addRoute(conversationId, platform, nativeChatId) {
  const key = `${platform}:${nativeChatId}`;
  if (!routesByConversation.has(conversationId)) {
    routesByConversation.set(conversationId, new Set());
  }
  routesByConversation.get(conversationId).add(key);
}

/**
 * Resolve a conversationId from config links, falling back to "platform:nativeChatId".
 * @param {string} platform
 * @param {string} nativeChatId
 * @returns {string}
 */
export function resolveConversationId(platform, nativeChatId) {
  const links = getConversationLinks();
  for (const link of links) {
    // Generic: match any key named "<platform>ChatId" or "<platform>Room" etc.
    const value = link[platform + 'ChatId'] || link[platform + 'Room'];
    if (value !== undefined && String(value) === String(nativeChatId)) {
      if (link.conversationId) return String(link.conversationId);
    }
  }

  if (links.length > 0) {
    log(
      'warn',
      `[Frontends] No conversationLink match for ${platform}:${nativeChatId} — routing in isolation. ` +
        'Check CB_CONVERSATION_LINKS_JSON format.',
    );
  }
  return `${platform}:${nativeChatId}`;
}

/**
 * Get all active routes for a conversationId (dynamic + config-defined).
 * @param {string} conversationId
 * @returns {string[]}
 */
export function getRoutes(conversationId) {
  const dynamic = routesByConversation.get(conversationId);
  const configRoutes = [];
  const links = getConversationLinks();
  for (const link of links) {
    if (String(link.conversationId) !== String(conversationId)) continue;
    // Collect all "<platform>ChatId" / "<platform>Room" keys from the link object.
    for (const key of Object.keys(link)) {
      if (key === 'conversationId') continue;
      const platform = key.replace(/(?:ChatId|Room)$/, '');
      if (platform !== key) {
        configRoutes.push(`${platform}:${link[key]}`);
      }
    }
  }
  return Array.from(new Set([...(dynamic || []), ...configRoutes]));
}

/**
 * Parse a "platform:nativeChatId" route string.
 * Handles nativeChatIds that contain colons (e.g. Signal phone numbers).
 * @param {string} route
 * @returns {{ platform: string, nativeChatId: string }}
 */
export function parseRoute(route) {
  const idx = route.indexOf(':');
  if (idx <= 0) return { platform: route, nativeChatId: '' };
  return { platform: route.slice(0, idx), nativeChatId: route.slice(idx + 1) };
}

/**
 * Clear all dynamic routes (call on ST client disconnect).
 */
export function clearRoutes() {
  routesByConversation.clear();
}

// ---------------------------------------------------------------------------
// Frontend registry
// ---------------------------------------------------------------------------

/**
 * Register a frontend plugin.
 * @param {string} platform  - Unique platform name (e.g. "livekit", "telegram")
 * @param {object} frontend  - Object with async methods matching the bridge API
 *                             (sendText, streamChunk, streamEnd, sendImages, …)
 */
export function registerFrontend(platform, frontend) {
  frontends.set(platform, frontend);
}

/**
 * Get the frontend plugin for a platform.
 * @param {string} platform
 * @returns {object|undefined}
 */
export function getFrontend(platform) {
  return frontends.get(platform);
}

/**
 * Get all currently registered platform names.
 * @returns {Set<string>}
 */
export function getRegisteredPlatforms() {
  return new Set(frontends.keys());
}

// ---------------------------------------------------------------------------
// Fanout
// ---------------------------------------------------------------------------

/**
 * Call a named method on every frontend registered for the given conversationId.
 * Errors in individual frontends are caught and logged; they do not abort fanout.
 *
 * @param {string} conversationId
 * @param {string} fnName  - Method name on the frontend object
 * @param {...any} args    - Additional arguments forwarded to the method
 * @returns {Promise<string[]>} Routes that were successfully invoked
 */
export async function fanout(conversationId, fnName, ...args) {
  const routes = getRoutes(conversationId);
  const invoked = [];
  for (const route of routes) {
    const { platform, nativeChatId } = parseRoute(route);
    const frontend = getFrontend(platform);
    if (!frontend || typeof frontend[fnName] !== 'function') continue;

    if (!canAttemptPlatform(platform)) {
      log('warn', `[Frontends] Circuit open for ${platform}; skipping ${fnName}.`);
      continue;
    }

    try {
      await frontend[fnName](nativeChatId, ...args);
      recordSuccess(platform);
      invoked.push(route);
    } catch (err) {
      recordFailure(platform);
      log('warn', `[Frontends] ${platform}.${fnName} failed for route ${route}: ${err.message}`);
    }
  }
  return invoked;
}

// ---------------------------------------------------------------------------
// Test-only reset helper (not called in production)
// ---------------------------------------------------------------------------

/**
 * Reset all internal state. Intended for use in tests only.
 * @internal
 */
export function _resetForTest() {
  frontends.clear();
  routesByConversation.clear();
  circuitStateByPlatform.clear();
  _conversationLinks = null;
  _pluginConfig = null;
}
