import {test} from 'node:test';
import assert from 'node:assert/strict';
import {legacyAnnotationId, annotationRanges, newClientUuid, readLegacyDraftSources, annotationSelectionValid} from '../src/components/annotation-helpers.js';
test('legacy receipts are stable and scoped to project storage and immutable anchor',()=>{
  const d={id:'draft 1',baseline:2,path:'src/a.rs',start:1,end:3,comment:'note'};
  const id=legacyAnnotationId('project-a',d);
  assert.match(id,/^[A-Za-z0-9_-]{1,128}$/);
  assert.equal(id,legacyAnnotationId('project-a',{...d,comment:'edited'}));
  assert.notEqual(id,legacyAnnotationId('project-b',d));
  assert.notEqual(id,legacyAnnotationId('project-a',{...d,start:2}));
  assert.notEqual(id,legacyAnnotationId('project-a',{...d,commit:'other'}));
  const copyFromAnotherSource={...d};
  assert.equal(id,legacyAnnotationId('project-a',copyFromAnotherSource));
});
test('multi-range annotation labels retain every range',()=>{
  assert.equal(annotationRanges({ranges:[[1,1],[4,7]]}),'1, 4–7');
});

test('UUID fallback supports insecure HTTP when getRandomValues is present',()=>{
  const uuid=newClientUuid({getRandomValues:bytes=>bytes.fill(0xab)});
  assert.match(uuid,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.throws(()=>newClientUuid({}),/Secure random IDs/);
});

test('local source inspection preserves original bytes and exposes old and unresolved drafts',()=>{
  const scoped='[ {"id":"s","path":"src/a.rs","start":1,"end":2} ]';
  const unresolved=JSON.stringify([{id:'u',path:'old/a.rs',start:2,end:3},{path:{broken:true},start:1,end:2,comment:{broken:true}}]);
  const entries=new Map([['p-comments',scoped],['p-legacy-unresolved-drafts',unresolved]]);
  const original=[...entries];
  const result=readLegacyDraftSources({getItem:key=>entries.get(key)??null},'p');
  assert.deepEqual(result.map(source=>source.name),['p-comments','p-legacy-unresolved-drafts']);
  assert.equal(result[0].raw,scoped);
  assert.equal(result[1].rows.length,1);
  assert.deepEqual([...entries],original);
});

test('annotation accepts physical excluded-only lines but rejects out-of-bounds and invalid signature scopes',()=>{
  assert.equal(annotationSelectionValid({mode:'lines',start:'2',end:'3',lineCount:4}),true);
  assert.equal(annotationSelectionValid({mode:'lines',start:'2',end:'5',lineCount:4}),false);
  assert.equal(annotationSelectionValid({mode:'signatures',signatureValid:false}),false);
  assert.equal(annotationSelectionValid({mode:'signatures',signatureValid:true}),true);
});
