import test from 'node:test';import assert from 'node:assert/strict';import {reviewPace} from '../src/components/review-pace.js';
test('ETA includes deferred in remaining and excludes accepted lines',()=>{const p=reviewPace([{total:100,human:20,agent:10,deferred:5}],[{lines:14},{lines:0}]);assert.equal(p.remaining,70);assert.equal(p.perDay,7);assert.equal(p.days,10)});
test('no rate gives no ETA unless complete',()=>{assert.equal(reviewPace([{total:2,human:0,agent:0}],[{lines:0}]).days,null);assert.equal(reviewPace([{total:2,human:2,agent:0}],[]).days,0)});
