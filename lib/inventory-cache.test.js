import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { InventoryCache } from './inventory-cache.js';

describe('InventoryCache', () => {
  let cache;

  beforeEach(() => {
    cache = new InventoryCache();
  });

  describe('update()', () => {
    it('should set bots and personas from full inventory', () => {
      cache.update({
        bots: [{ name: 'Alice' }, { name: 'Bob' }],
        personas: [{ name: 'User1' }],
        metadata: { version: 1 },
      });

      const all = cache.getAll();
      assert.equal(all.bots.length, 2);
      assert.equal(all.personas.length, 1);
      assert.equal(all.metadata.version, 1);
    });

    it('should ignore invalid input', () => {
      cache.update(null);
      assert.equal(cache.getAll().bots.length, 0);

      cache.update('not-an-object');
      assert.equal(cache.getAll().bots.length, 0);
    });

    it('should overwrite previous data', () => {
      cache.update({ bots: [{ name: 'Alice' }] });
      cache.update({ bots: [{ name: 'Bob' }] });
      assert.equal(cache.getAll().bots.length, 1);
      assert.equal(cache.getAll().bots[0].name, 'Bob');
    });
  });

  describe('applyDelta()', () => {
    it('should add a new bot', () => {
      cache.applyDelta({ type: 'bot', name: 'Alice', data: { voiceId: 'v1' } });
      const bot = cache.getBot('Alice');
      assert.ok(bot);
      assert.equal(bot.voiceId, 'v1');
    });

    it('should update an existing bot', () => {
      cache.update({ bots: [{ name: 'Alice', voiceId: 'v1' }] });
      cache.applyDelta({ type: 'bot', name: 'Alice', data: { voiceId: 'v2' } });
      assert.equal(cache.getBot('Alice').voiceId, 'v2');
    });

    it('should add a new persona', () => {
      cache.applyDelta({ type: 'persona', name: 'User1', data: { avatar: 'a.png' } });
      assert.ok(cache.getPersona('User1'));
    });

    it('should ignore invalid delta', () => {
      cache.applyDelta(null);
      cache.applyDelta({ type: 'bot' }); // missing name
      assert.equal(cache.getAll().bots.length, 0);
    });
  });

  describe('getBot()', () => {
    it('should return null for unknown bot', () => {
      assert.equal(cache.getBot('Nobody'), null);
    });

    it('should find a bot by name', () => {
      cache.update({ bots: [{ name: 'Alice', mood: 'happy' }] });
      const bot = cache.getBot('Alice');
      assert.equal(bot.mood, 'happy');
    });
  });

  describe('getPersona()', () => {
    it('should return null for unknown persona', () => {
      assert.equal(cache.getPersona('Nobody'), null);
    });

    it('should find a persona by name', () => {
      cache.update({ personas: [{ name: 'User1', color: 'blue' }] });
      assert.equal(cache.getPersona('User1').color, 'blue');
    });
  });

  describe('getAll()', () => {
    it('should return copies (not references)', () => {
      cache.update({ bots: [{ name: 'Alice' }], personas: [], metadata: { x: 1 } });
      const all1 = cache.getAll();
      all1.bots.push({ name: 'Injected' });
      all1.metadata.y = 2;
      assert.equal(cache.getAll().bots.length, 1);
      assert.equal(cache.getAll().metadata.y, undefined);
    });
  });
});
