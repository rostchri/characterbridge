/**
 * frontend-manager.test.js — CharacterBridge: Frontend Manager Tests
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Integration and unit tests for the multi-frontend routing logic.
 * Key areas: fanout error isolation, route parsing, circuit breaker.
 * Run with: node --test lib/frontend-manager.test.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addRoute,
  fanout,
  registerFrontend,
  parseRoute,
  canAttemptPlatform,
  _resetForTest,
} from './frontend-manager.js';

// Reset module state before each test to keep tests isolated.
// Because ESM modules are singletons we use the exported _resetForTest helper.
test.beforeEach(() => {
  _resetForTest();
});

test('fanout continues when one frontend throws', async () => {
  const delivered = [];
  const conversationId = `test-${Date.now()}-a`;

  registerFrontend('ok', {
    async sendText(chatId, text) {
      delivered.push(`${chatId}:${text}`);
    },
  });

  registerFrontend('bad', {
    async sendText() {
      throw new Error('boom');
    },
  });

  addRoute(conversationId, 'ok', '123');
  addRoute(conversationId, 'bad', '456');

  const invoked = await fanout(conversationId, 'sendText', 'hello');
  assert.deepEqual(delivered, ['123:hello']);
  assert.ok(invoked.includes('ok:123'));
  assert.ok(!invoked.includes('bad:456'));
});

test('parseRoute keeps native chat id when it contains colons', () => {
  const parsed = parseRoute('signal:+12:34:56');
  assert.equal(parsed.platform, 'signal');
  assert.equal(parsed.nativeChatId, '+12:34:56');
});

test('circuit breaker opens after threshold and skips attempts', async () => {
  // Provide plugin config via env override — set failureThreshold to 1.
  process.env.CB_PLUGIN_CONFIG_JSON = JSON.stringify({
    telegram: { circuitBreaker: { enabled: true, failureThreshold: 1, cooldownSeconds: 60 } },
  });
  _resetForTest();

  const conversationId = `test-${Date.now()}-b`;
  let attempts = 0;

  registerFrontend('telegram', {
    async sendText() {
      attempts += 1;
      throw new Error('down');
    },
  });

  addRoute(conversationId, 'telegram', '100');

  await fanout(conversationId, 'sendText', 'hello');
  await fanout(conversationId, 'sendText', 'hello-again');

  assert.equal(attempts, 1);
  assert.equal(canAttemptPlatform('telegram'), false);

  delete process.env.CB_PLUGIN_CONFIG_JSON;
});

test('fanout returns empty array when no routes registered', async () => {
  const result = await fanout('unknown-conv', 'sendText', 'hi');
  assert.deepEqual(result, []);
});

test('parseRoute handles platform with no nativeChatId', () => {
  const parsed = parseRoute('livekit:');
  assert.equal(parsed.platform, 'livekit');
  assert.equal(parsed.nativeChatId, '');
});
