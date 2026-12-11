import test from 'node:test';import assert from 'node:assert/strict';import {selectLine} from '../src/components/selection.js';
test('single click selects a complete range and repeating it clears selection',()=>{assert.deepEqual(selectLine('','',12),['12','12']);assert.deepEqual(selectLine('12','12',12),['','']);});
test('a different second click extends the range in either direction',()=>{assert.deepEqual(selectLine('12','12',15),['12','15']);assert.deepEqual(selectLine('12','12',8),['8','12']);assert.deepEqual(selectLine('8','12',4),['4','4']);});
