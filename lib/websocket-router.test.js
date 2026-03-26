import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from './websocket-router.js';
import { InventoryCache } from './inventory-cache.js';

describe('websocket-router', () => {
  let router;
  let inventoryCache;
  let sentData;
  let ttsRequests;

  beforeEach(() => {
    inventoryCache = new InventoryCache();
    sentData = [];
    ttsRequests = [];

    router = createRouter({
      inventoryCache,
      livekitClient: {
        sendData: async (payload) => { sentData.push(payload); },
      },
      elixirClient: {
        requestTTS: async (text, voiceId, room) => { ttsRequests.push({ text, voiceId, room }); },
      },
      livekitRoom: 'test-room',
    });
  });

  it('should update inventory on character_inventory', async () => {
    await router.handlePacket({
      type: 'character_inventory',
      bots: [{ name: 'Alice' }],
      personas: [],
      metadata: {},
    });
    assert.equal(inventoryCache.getBot('Alice').name, 'Alice');
  });

  it('should send stream_delta on stream_chunk', async () => {
    await router.handlePacket({
      type: 'stream_chunk',
      delta: 'Hello',
      charName: 'Alice',
    });
    assert.equal(sentData.length, 1);
    assert.equal(sentData[0].type, 'stream_delta');
    assert.equal(sentData[0].text, 'Hello');
  });

  it('should send stream_end and request TTS on stream_end', async () => {
    // First send a chunk to fill the buffer
    await router.handlePacket({
      type: 'stream_chunk',
      delta: 'Hello world',
      voiceId: 'voice-1',
      charName: 'Alice',
    });

    await router.handlePacket({
      type: 'stream_end',
      charName: 'Alice',
    });

    // stream_delta from chunk + stream_end
    assert.equal(sentData.length, 2);
    assert.equal(sentData[1].type, 'stream_end');
    // TTS should be requested
    assert.equal(ttsRequests.length, 1);
    assert.equal(ttsRequests[0].text, 'Hello world');
    assert.equal(ttsRequests[0].voiceId, 'voice-1');
    assert.equal(ttsRequests[0].room, 'test-room');
  });

  it('should not request TTS if buffer is empty', async () => {
    await router.handlePacket({
      type: 'stream_end',
      charName: 'Alice',
      voiceId: 'voice-1',
    });
    assert.equal(ttsRequests.length, 0);
  });

  it('should send chat_message on ai_reply', async () => {
    await router.handlePacket({
      type: 'ai_reply',
      text: 'Hi there',
      charName: 'Alice',
    });
    assert.equal(sentData[0].type, 'chat_message');
    assert.equal(sentData[0].text, 'Hi there');
  });

  it('should send expression on expression_update', async () => {
    await router.handlePacket({
      type: 'expression_update',
      emotion: 'happy',
      charName: 'Alice',
    });
    assert.equal(sentData[0].type, 'expression');
    assert.equal(sentData[0].expression, 'happy');
  });

  it('should send typing on typing_action', async () => {
    await router.handlePacket({
      type: 'typing_action',
      active: true,
      charName: 'Alice',
    });
    assert.equal(sentData[0].type, 'typing');
    assert.equal(sentData[0].active, true);
  });

  it('should handle unknown packet type without error', async () => {
    await router.handlePacket({ type: 'unknown_type', data: {} });
    assert.equal(sentData.length, 0);
    assert.equal(ttsRequests.length, 0);
  });

  it('should handle packet without type field', async () => {
    await router.handlePacket({ data: 'hello' });
    assert.equal(sentData.length, 0);
  });

  it('should handle null packet', async () => {
    await router.handlePacket(null);
    assert.equal(sentData.length, 0);
  });

  it('should handle missing fields gracefully', async () => {
    await router.handlePacket({ type: 'stream_chunk' });
    assert.equal(sentData.length, 1);
    assert.equal(sentData[0].text, '');
  });
});
