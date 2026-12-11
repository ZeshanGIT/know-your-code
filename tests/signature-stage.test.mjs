import test from 'node:test';
import assert from 'node:assert/strict';
import {signatureStage} from '../src/components/signature-view.js';

const path='app/src/lib.rs';
const baseline=4;
const scope=(staged, extra={})=>({staged, baseline, path, eligible:[1,2,3,4,5,6,8,9,10], ...extra});
const pending={state:'pending', lines:[2,3,4]};
const human={state:'human', lines:[8,9,10]};

test('a signature whose credited lines are all inside the staged range says Staged',()=>{
  const stage=signatureStage(pending, scope([{baseline, path, start:1, end:6}]));
  assert.equal(stage.coverage, 'full');
  assert.equal(stage.label, 'Staged');
  assert.equal(stage.state, 'pending');
  assert.equal(stage.covered, 3);
});

test('a signature with only some credited lines staged says Partly staged',()=>{
  const stage=signatureStage(pending, scope([{baseline, path, start:2, end:3}]));
  assert.equal(stage.coverage, 'partial');
  assert.equal(stage.label, 'Partly staged');
  assert.deepEqual({state:stage.state, covered:stage.covered, credited:stage.credited}, {state:'pending', covered:2, credited:3});
});

test('a reviewed signature keeps its mark and also shows that it is staged',()=>{
  for (const state of ['human','agent','deferred']) {
    const stage=signatureStage({state, lines:[8,9,10]}, scope([{baseline, path, start:8, end:10}]));
    assert.equal(stage.state, state);
    assert.equal(stage.label, 'Staged');
  }
  const partial=signatureStage(human, scope([{baseline, path, start:8, end:8}]));
  assert.equal(partial.state, 'human');
  assert.equal(partial.label, 'Partly staged');
});

test('staged ranges from another baseline or path do not label this signature',()=>{
  const staged=[
    {baseline:3, path, start:2, end:4},
    {baseline, path:'app/src/other.rs', start:2, end:4},
  ];
  const stage=signatureStage(pending, scope(staged));
  assert.equal(stage.coverage, 'none');
  assert.equal(stage.label, null);
  assert.equal(stage.state, 'pending');
});

test('overlapping ranges count each credited line once and can complete a signature together',()=>{
  const overlapping=signatureStage(pending, scope([
    {baseline, path, start:2, end:4},
    {baseline, path, start:3, end:5},
    {baseline, path, start:2, end:3},
  ]));
  assert.equal(overlapping.coverage, 'full');
  assert.equal(overlapping.covered, 3);
  const stillPartial=signatureStage({state:'pending', lines:[2,3,4,5]}, scope([
    {baseline, path, start:2, end:3},
    {baseline, path, start:3, end:3},
  ]));
  assert.equal(stillPartial.coverage, 'partial');
  assert.equal(stillPartial.covered, 2);
  assert.equal(stillPartial.credited, 4);
});

test('excluded lines inside a staged range are not credited',()=>{
  const unit={state:'pending', lines:[4,5,6]};
  const onlyExcluded=signatureStage(unit, scope([{baseline, path, start:6, end:7}], {eligible:[4,5]}));
  assert.equal(onlyExcluded.coverage, 'none');
  assert.equal(onlyExcluded.credited, 2);
  const restCovered=signatureStage(unit, scope([{baseline, path, start:4, end:7}], {eligible:[4,5]}));
  assert.equal(restCovered.coverage, 'full');
  assert.equal(restCovered.label, 'Staged');
  assert.equal(restCovered.covered, 2);
});

test('removing or committing the staged range clears the label',()=>{
  const staged=[{id:9, baseline, path, start:2, end:4}];
  assert.equal(signatureStage(pending, scope(staged)).label, 'Staged');
  const removed=staged.filter(item=>item.id!==9);
  const cleared=signatureStage(pending, scope(removed));
  assert.equal(cleared.label, null);
  assert.equal(cleared.coverage, 'none');
  assert.equal(cleared.state, 'pending');
  assert.equal(signatureStage(human, scope([])).label, null);
});

test('a signature with no credited lines stays unmarked even when the file range is staged',()=>{
  const stage=signatureStage({state:null, lines:[]}, scope([{baseline, path, start:1, end:100}]));
  assert.equal(stage.coverage, 'none');
  assert.equal(stage.label, null);
  assert.equal(stage.state, null);
});
