import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

describe('config', () => {
  const REQUIRED_VARS = {
    CB_SHARED_SECRET: 'test-secret',
    CB_LIVEKIT_URL: 'wss://livekit.example.com',
    CB_LIVEKIT_API_KEY: 'api-key',
    CB_LIVEKIT_API_SECRET: 'api-secret',
    CB_ELIXIR_URL: 'http://elixir:4000',
  };

  let savedEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
    // Set all required vars
    Object.assign(process.env, REQUIRED_VARS);
  });

  afterEach(() => {
    // Restore original env
    for (const key of Object.keys(REQUIRED_VARS)) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    // Restore optional vars too
    for (const key of ['CB_WS_PORT', 'CB_HTTP_PORT', 'CB_LIVEKIT_ROOM', 'LOG_LEVEL']) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('should load with all required vars set', async () => {
    // Re-import to get fresh config (dynamic import to avoid caching issues)
    const { loadConfig } = await import('./config.js');
    const config = loadConfig();
    assert.equal(config.sharedSecret, 'test-secret');
    assert.equal(config.livekitUrl, 'wss://livekit.example.com');
    assert.equal(config.livekitApiKey, 'api-key');
    assert.equal(config.livekitApiSecret, 'api-secret');
    assert.equal(config.elixirUrl, 'http://elixir:4000');
  });

  it('should use default values for optional vars', async () => {
    const { loadConfig } = await import('./config.js');
    const config = loadConfig();
    assert.equal(config.wsPort, 2333);
    assert.equal(config.httpPort, 8080);
    assert.equal(config.livekitRoom, 'characterbridge');
    assert.equal(config.logLevel, 'info');
  });

  it('should use custom values for optional vars', async () => {
    process.env.CB_WS_PORT = '3000';
    process.env.CB_HTTP_PORT = '9090';
    process.env.CB_LIVEKIT_ROOM = 'myroom';
    process.env.LOG_LEVEL = 'debug';

    const { loadConfig } = await import('./config.js');
    const config = loadConfig();
    assert.equal(config.wsPort, 3000);
    assert.equal(config.httpPort, 9090);
    assert.equal(config.livekitRoom, 'myroom');
    assert.equal(config.logLevel, 'debug');
  });

  it('should throw when CB_SHARED_SECRET is missing', async () => {
    delete process.env.CB_SHARED_SECRET;
    const { loadConfig } = await import('./config.js');
    assert.throws(() => loadConfig(), /CB_SHARED_SECRET/);
  });

  it('should throw when CB_LIVEKIT_URL is missing', async () => {
    delete process.env.CB_LIVEKIT_URL;
    const { loadConfig } = await import('./config.js');
    assert.throws(() => loadConfig(), /CB_LIVEKIT_URL/);
  });

  it('should throw listing all missing vars', async () => {
    delete process.env.CB_SHARED_SECRET;
    delete process.env.CB_LIVEKIT_URL;
    delete process.env.CB_LIVEKIT_API_KEY;
    const { loadConfig } = await import('./config.js');
    assert.throws(() => loadConfig(), /CB_SHARED_SECRET.*CB_LIVEKIT_URL.*CB_LIVEKIT_API_KEY/);
  });

  it('should return a frozen object', async () => {
    const { loadConfig } = await import('./config.js');
    const config = loadConfig();
    assert.ok(Object.isFrozen(config));
  });
});
