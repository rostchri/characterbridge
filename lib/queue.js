/**
 * queue.js — CharacterBridge: Per-Channel Message Queue
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Serialises message sends and deletes within a channel so arrival order is
 * preserved. Each enqueue() call chains onto the previous promise for that
 * channel; the slot is freed automatically once the tail resolves.
 *
 * Stream edits bypass this queue intentionally — they fire directly to stay
 * real-time. Only stream_end (final post), ai_reply, and image operations use
 * the queue.
 * @module queue
 */

import { log } from './logger.js';

const QUEUE_TASK_TIMEOUT_MS = parseInt(process.env.CB_QUEUE_TASK_TIMEOUT_MS, 10) || 30_000;

const channelQueues = {};

/**
 * Race a promise against a per-channel timeout.
 * @param {Promise<any>} promise
 * @param {string} channelId
 * @returns {Promise<any>}
 */
function withTimeout(promise, channelId) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(
        new Error(
          `Queue task timed out after ${QUEUE_TASK_TIMEOUT_MS}ms for channel ${channelId}`,
        ),
      );
    }, QUEUE_TASK_TIMEOUT_MS);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timeoutId);
  });
}

/**
 * Enqueue a task for a channel. Tasks within the same channel run sequentially.
 * @param {string} channelId - Logical channel / conversation ID
 * @param {() => Promise<any>} fn - Async function to execute
 * @returns {Promise<void>}
 */
export function enqueue(channelId, fn) {
  const prev = channelQueues[channelId] || Promise.resolve();
  const next = prev
    .then(() =>
      withTimeout(
        Promise.resolve().then(() => fn()),
        channelId,
      ),
    )
    .catch((err) => {
      log('error', `[Queue] Error in channel ${channelId}: ${err.message}`);
    });
  channelQueues[channelId] = next;
  next.then(() => {
    if (channelQueues[channelId] === next) delete channelQueues[channelId];
  });
  return next;
}

/**
 * Discard all pending queue tails (e.g. on disconnect).
 * In-flight tasks still complete; future enqueues start fresh.
 */
export function clearAllQueues() {
  for (const channelId of Object.keys(channelQueues)) {
    delete channelQueues[channelId];
  }
}
