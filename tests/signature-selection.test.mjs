import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSignatures} from '../src/components/signature-selection.js';

const order=[0,1,2,3];

test('plain click selects only that signature',()=>{
  const next=selectSignatures({selected:[0,1],anchor:0},2,order,{});
  assert.deepEqual(next,{selected:[2],anchor:2});
});

test('command or ctrl click toggles and moves the anchor',()=>{
  const added=selectSignatures({selected:[0],anchor:0},2,order,{toggle:true});
  assert.deepEqual(added,{selected:[0,2],anchor:2});
  const removed=selectSignatures(added,0,order,{toggle:true});
  assert.deepEqual(removed,{selected:[2],anchor:0});
});

test('shift click selects the displayed range and keeps the anchor',()=>{
  const next=selectSignatures({selected:[0],anchor:0},3,order,{range:true});
  assert.deepEqual(next,{selected:[0,1,2,3],anchor:0});
});

test('shift plus command adds the range without dropping the rest',()=>{
  const next=selectSignatures({selected:[0],anchor:1},3,order,{range:true,toggle:true});
  assert.deepEqual(next,{selected:[0,1,2,3],anchor:1});
});

test('range follows the filtered and grouped display order',()=>{
  const displayed=[2,0,1];
  const anchored=selectSignatures({selected:[],anchor:null},2,displayed,{});
  const ranged=selectSignatures(anchored,1,displayed,{range:true});
  assert.deepEqual(ranged.selected,[2,0,1]);
  assert.equal(ranged.anchor,2);
  const hidden=selectSignatures({selected:[2,9],anchor:9},0,[2,0],{range:true});
  assert.deepEqual(hidden.selected,[0]);
  assert.equal(hidden.anchor,0);
});
