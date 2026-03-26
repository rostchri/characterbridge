import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PersonaMap } from './persona-map.js';

describe('PersonaMap', () => {
  let map;

  beforeEach(() => {
    map = new PersonaMap();
  });

  it('should set and get a mapping', () => {
    map.setMapping('pid-1', 'Alice');
    assert.equal(map.getPersona('pid-1'), 'Alice');
  });

  it('should return undefined for unknown participant', () => {
    assert.equal(map.getPersona('unknown'), undefined);
  });

  it('should overwrite existing mapping', () => {
    map.setMapping('pid-1', 'Alice');
    map.setMapping('pid-1', 'Bob');
    assert.equal(map.getPersona('pid-1'), 'Bob');
  });

  it('should remove a mapping', () => {
    map.setMapping('pid-1', 'Alice');
    const removed = map.removeMapping('pid-1');
    assert.equal(removed, true);
    assert.equal(map.getPersona('pid-1'), undefined);
  });

  it('should return false when removing non-existent mapping', () => {
    assert.equal(map.removeMapping('nope'), false);
  });

  it('should track size correctly', () => {
    assert.equal(map.size, 0);
    map.setMapping('pid-1', 'Alice');
    assert.equal(map.size, 1);
    map.setMapping('pid-2', 'Bob');
    assert.equal(map.size, 2);
    map.removeMapping('pid-1');
    assert.equal(map.size, 1);
  });

  it('should return all mappings', () => {
    map.setMapping('pid-1', 'Alice');
    map.setMapping('pid-2', 'Bob');
    const all = map.getAll();
    assert.deepEqual(all, { 'pid-1': 'Alice', 'pid-2': 'Bob' });
  });
});
