/**
 * persona-map.js — CharacterBridge: User Persona Map
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Manages the mapping from platform user IDs to SillyTavern persona names.
 * Two sources are merged at runtime:
 *
 *   1. Static per-platform config maps (e.g. via CB_PERSONA_MAP_JSON env var).
 *      Useful for assigning personas that users cannot change themselves.
 *   2. data/persona-map.json — runtime file updated by save_user_persona packets.
 *      User-saved preferences take priority over the static config.
 *
 * The JSON file is written atomically on every save so a crash mid-write
 * cannot corrupt it.
 *
 * createPersonaMapStore(options) is exported for use in tests, allowing
 * injection of a custom file path and config object.
 * @module persona-map
 */

import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAP_FILE = join(__dirname, '..', 'data', 'persona-map.json');

/**
 * Create a persona map store with injectable dependencies (for testing).
 *
 * @param {object} [options]
 * @param {string}   [options.filePath]  - Path to the JSON persistence file.
 * @param {() => object} [options.getConfig] - Returns config object with per-platform maps.
 * @param {() => Function} [options.getLog] - Returns a log(level, msg) function.
 * @returns {{ load: Function, getPersonaForUser: Function, setPersonaForUser: Function }}
 */
export function createPersonaMapStore(options = {}) {
  const filePath = options.filePath || DEFAULT_MAP_FILE;
  const getConfig = options.getConfig || (() => ({}));
  const getLog = options.getLog || (() => () => {});

  let runtimeMap = {};

  /**
   * Load persisted persona map from disk.
   */
  function load() {
    const log = getLog();
    let fileCount = 0;
    try {
      runtimeMap = JSON.parse(readFileSync(filePath, 'utf8'));
      fileCount = Object.values(runtimeMap).reduce(
        (n, m) => n + Object.keys(m).length,
        0,
      );
    } catch (err) {
      runtimeMap = {};
      if (err.code !== 'ENOENT') {
        log('warn', `[PersonaMap] Could not read persona-map.json: ${err.message}`);
      }
    }

    const cfg = getConfig();
    // Config maps are keyed as "<platform>PersonaMap" (e.g. discordPersonaMap).
    const configCount = Object.keys(cfg).reduce((n, key) => {
      if (key.endsWith('PersonaMap') && cfg[key] && typeof cfg[key] === 'object') {
        return n + Object.keys(cfg[key]).length;
      }
      return n;
    }, 0);

    const total = fileCount + configCount;
    log(
      'info',
      `[PersonaMap] ${total} persona mapping${total !== 1 ? 's' : ''} loaded` +
        (total > 0
          ? ` (${fileCount} user-saved, ${configCount} from config)`
          : ' - none configured yet'),
    );
  }

  /**
   * Returns the persona name mapped to the given user, or null if none.
   * Runtime (user-saved) entries take priority over the static config.
   *
   * @param {string} platform - e.g. "discord", "livekit"
   * @param {string} userId   - Platform-native user ID
   * @returns {string|null}
   */
  function getPersonaForUser(platform, userId) {
    if (!userId) return null;

    const platformMap = runtimeMap[platform];
    if (
      platformMap &&
      Object.prototype.hasOwnProperty.call(platformMap, userId)
    ) {
      return platformMap[userId] || null;
    }

    const cfg = getConfig();
    return cfg[platform + 'PersonaMap']?.[userId] ?? null;
  }

  /**
   * Saves or removes a user-persona mapping and writes the updated map to disk.
   *
   * @param {string}      platform    - e.g. "discord", "livekit"
   * @param {string}      userId      - Platform-native user ID
   * @param {string|null} personaName - Persona name to save, or null to remove
   */
  function setPersonaForUser(platform, userId, personaName) {
    const log = getLog();
    if (!userId) return;

    if (!runtimeMap[platform]) runtimeMap[platform] = {};

    if (personaName === null || personaName === undefined) {
      delete runtimeMap[platform][userId];
      if (Object.keys(runtimeMap[platform]).length === 0) {
        delete runtimeMap[platform];
      }
    } else {
      runtimeMap[platform][userId] = personaName;
    }

    try {
      const tmp = filePath + '.tmp';
      writeFileSync(tmp, JSON.stringify(runtimeMap, null, 2), 'utf8');
      renameSync(tmp, filePath);
    } catch (err) {
      log('error', `[PersonaMap] Failed to save persona map: ${err.message}`);
    }
  }

  return { load, getPersonaForUser, setPersonaForUser };
}

// ---------------------------------------------------------------------------
// Default module-level singleton used by the application bootstrap.
// ---------------------------------------------------------------------------

const _defaultStore = createPersonaMapStore();

/** The active ST persona name sent by the extension on connect. */
let _defaultPersonaName = null;

/** Whether the extension has cross-platform relay enabled. */
let _crossPlatformRelay = true;

export const load = () => _defaultStore.load();
export const getPersonaForUser = (p, u) => _defaultStore.getPersonaForUser(p, u);
export const setPersonaForUser = (p, u, n) => _defaultStore.setPersonaForUser(p, u, n);

export function setDefaultPersonaName(name) {
  _defaultPersonaName = name || null;
}

export function getDefaultPersonaName() {
  return _defaultPersonaName;
}

export function setCrossRelayEnabled(val) {
  _crossPlatformRelay = val !== false;
}

export function isCrossRelayEnabled() {
  return _crossPlatformRelay;
}
