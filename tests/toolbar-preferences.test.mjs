import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PINNED, loadToolbarPreferences, moveToolbarAction, normalizeToolbarPreferences, saveToolbarPreferences } from '../src/components/toolbar-preferences.js';

test('invalid and unsupported preferences restore defaults; valid ids deduplicate', () => {
  assert.deepEqual(normalizeToolbarPreferences(null), DEFAULT_PINNED);
  assert.deepEqual(normalizeToolbarPreferences({ version: 2, pinned: ['copy'] }), DEFAULT_PINNED);
  assert.deepEqual(normalizeToolbarPreferences({ version: 1, pinned: ['copy', 'unknown', 'copy', 'stage'] }), ['copy', 'stage']);
  assert.deepEqual(normalizeToolbarPreferences({ version: 1, pinned: [] }), []);
});
test('reorder respects bounds and preserves the remaining order', () => {
  assert.deepEqual(moveToolbarAction(['human', 'copy', 'stage'], 'copy', -1), ['copy', 'human', 'stage']);
  assert.deepEqual(moveToolbarAction(['human', 'copy'], 'human', -1), ['human', 'copy']);
  assert.deepEqual(moveToolbarAction(['human', 'copy'], 'missing', 1), ['human', 'copy']);
});
test('preferences persist independently per project and survive malformed storage', () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  assert.equal(saveToolbarPreferences(storage, 'project-a', ['copy', 'stage', 'copy']), true);
  assert.deepEqual(loadToolbarPreferences(storage, 'project-a'), ['copy', 'stage']);
  assert.deepEqual(loadToolbarPreferences(storage, 'project-b'), DEFAULT_PINNED);
  data.set('project-a-selection-toolbar-v1', '{broken');
  assert.deepEqual(loadToolbarPreferences(storage, 'project-a'), DEFAULT_PINNED);
  saveToolbarPreferences(storage, 'project-a', DEFAULT_PINNED);
  assert.deepEqual(loadToolbarPreferences(storage, 'project-a'), DEFAULT_PINNED);
  assert.equal(saveToolbarPreferences({ setItem() { throw Error('blocked'); } }, 'x', []), false);
});
