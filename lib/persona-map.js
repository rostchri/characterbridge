/**
 * Maps LiveKit participant IDs to SillyTavern persona names.
 * Ported from Discord-Connector server/persona-map.js.
 * @module persona-map
 */

import { log } from './logger.js';

export class PersonaMap {
  constructor() {
    /** @type {Map<string, string>} */
    this._map = new Map();
  }

  /**
   * Set a participant → persona mapping.
   * @param {string} livekitPid - LiveKit participant identity
   * @param {string} personaName - SillyTavern persona name
   */
  setMapping(livekitPid, personaName) {
    this._map.set(livekitPid, personaName);
    log('debug', 'persona-map: set', { livekitPid, personaName });
  }

  /**
   * Get the persona name for a participant.
   * @param {string} livekitPid
   * @returns {string|undefined}
   */
  getPersona(livekitPid) {
    return this._map.get(livekitPid);
  }

  /**
   * Remove a participant mapping.
   * @param {string} livekitPid
   * @returns {boolean} true if the mapping existed
   */
  removeMapping(livekitPid) {
    const had = this._map.delete(livekitPid);
    if (had) log('debug', 'persona-map: removed', { livekitPid });
    return had;
  }

  /**
   * Get all current mappings.
   * @returns {Record<string, string>}
   */
  getAll() {
    return Object.fromEntries(this._map);
  }

  /**
   * Number of active mappings.
   * @returns {number}
   */
  get size() {
    return this._map.size;
  }
}
