/**
 * In-memory cache for SillyTavern character inventory.
 * @module inventory-cache
 */

import { log } from './logger.js';

export class InventoryCache {
  constructor() {
    /** @type {{ name: string, [key: string]: unknown }[]} */
    this._bots = [];
    /** @type {{ name: string, [key: string]: unknown }[]} */
    this._personas = [];
    /** @type {Record<string, unknown>} */
    this._metadata = {};
  }

  /**
   * Replace the full inventory.
   * @param {{ bots?: object[], personas?: object[], metadata?: object }} inventory
   */
  update(inventory) {
    if (!inventory || typeof inventory !== 'object') {
      log('warn', 'inventory-cache: ignoring invalid update', { inventory });
      return;
    }
    if (Array.isArray(inventory.bots)) this._bots = inventory.bots;
    if (Array.isArray(inventory.personas)) this._personas = inventory.personas;
    if (inventory.metadata && typeof inventory.metadata === 'object') {
      this._metadata = inventory.metadata;
    }
    log('info', 'inventory-cache: updated', {
      bots: this._bots.length,
      personas: this._personas.length,
    });
  }

  /**
   * Apply a delta update to a single bot or persona.
   * @param {{ type: 'bot'|'persona', name: string, data: object }} delta
   */
  applyDelta(delta) {
    if (!delta || !delta.type || !delta.name) {
      log('warn', 'inventory-cache: ignoring invalid delta', { delta });
      return;
    }

    const list = delta.type === 'bot' ? this._bots : this._personas;
    const idx = list.findIndex((item) => item.name === delta.name);

    if (idx >= 0) {
      list[idx] = { ...list[idx], ...delta.data };
    } else {
      list.push({ name: delta.name, ...delta.data });
    }

    log('debug', 'inventory-cache: delta applied', { type: delta.type, name: delta.name });
  }

  /**
   * Return the full inventory snapshot.
   * @returns {{ bots: object[], personas: object[], metadata: object }}
   */
  getAll() {
    return {
      bots: [...this._bots],
      personas: [...this._personas],
      metadata: { ...this._metadata },
    };
  }

  /**
   * Find a bot by name.
   * @param {string} name
   * @returns {object|null}
   */
  getBot(name) {
    return this._bots.find((b) => b.name === name) ?? null;
  }

  /**
   * Find a persona by name.
   * @param {string} name
   * @returns {object|null}
   */
  getPersona(name) {
    return this._personas.find((p) => p.name === name) ?? null;
  }
}
