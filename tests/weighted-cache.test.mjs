import test from 'node:test';
import assert from 'node:assert/strict';
import {createWeightedCache,estimateTokens} from '../src/components/weighted-cache.js';

const get=(cache,namespace,source,compute,weight=()=>1)=>cache.getOrCreate(namespace,source,compute,weight);
test('A → B → A hits, changed exact source and namespace miss',()=>{
 const cache=createWeightedCache({maxEntries:4,maxBytes:100,maxEntryBytes:100});let calls=0;
 const make=()=>({serial:++calls});const a=get(cache,'rust:v1:lines','a',make);
 get(cache,'rust:v1:lines','b',make);assert.equal(get(cache,'rust:v1:lines','a',make),a);
 assert.notEqual(get(cache,'rust:v1:lines','a ',make),a);assert.notEqual(get(cache,'rust:v1:fragments','a',make),a);assert.equal(calls,4);
});
test('entry and weight limits evict least recently used, oversize is never cached',()=>{
 const cache=createWeightedCache({maxEntries:2,maxBytes:5,maxEntryBytes:4});let calls=0;const make=()=>++calls;const weight=(_,value)=>value===99?99:2;
 get(cache,'n','a',make,weight);get(cache,'n','b',make,weight);get(cache,'n','a',make,weight);get(cache,'n','c',make,weight);
 assert.equal(cache.size,2);assert.equal(cache.weight,4);get(cache,'n','b',make,weight);assert.equal(calls,4);
 const oversize=()=>{calls++;return 99;};get(cache,'n','huge',oversize,weight);get(cache,'n','huge',oversize,weight);assert.equal(calls,6);assert.equal(cache.size,2);
});
test('weight estimates include raw text, classes, tokens and line arrays',()=>{
 assert.ok(estimateTokens('long',[{text:'x',classes:'a'}],'n')>estimateTokens('x',[],'n'));
 assert.ok(estimateTokens('x',[[{text:'x',classes:'a'}]],'n')>estimateTokens('x',[{text:'x',classes:'a'}],'n'));
});
