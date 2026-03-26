/**
 * Structured JSON logger writing to stderr.
 * @module logger
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const level = LEVELS[process.env.LOG_LEVEL || 'info'] ?? 2;

/**
 * Write a structured JSON log entry to stderr.
 * @param {'error'|'warn'|'info'|'debug'} lvl - Log level
 * @param {string} msg - Log message
 * @param {object} [data={}] - Additional structured data
 */
export function log(lvl, msg, data = {}) {
  if (LEVELS[lvl] > level) return;
  const entry = { ts: new Date().toISOString(), level: lvl, msg, ...data };
  process.stderr.write(JSON.stringify(entry) + '\n');
}
