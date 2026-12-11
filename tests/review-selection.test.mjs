import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSelection} from '../src/components/review-selection.js';

test('line selection counts only eligible lines and rejects invalid ranges',()=>{
 const base={mode:'lines',eligible:[2,4],lineCount:5};
 assert.deepEqual(reviewSelection({...base,start:'1',end:'4'}),{valid:true,count:2,start:1,end:4});
 assert.deepEqual(reviewSelection({...base,start:'1e0',end:'4e0'}),{valid:true,count:2,start:1,end:4});
 for(const [start,end] of [['',''],['3','3'],['4','2'],['1','6'],['1.5','4']]) assert.equal(reviewSelection({...base,start,end}).valid,false);
});
test('signature selection counts union and refuses uncounted or missing units',()=>{
 const base={mode:'signatures',eligible:[2,4,6],units:[{ord:1,lines:[2,4]},{ord:2,lines:[4,6]},{ord:3,lines:[5]}]};
 assert.deepEqual(reviewSelection({...base,selected:[1,2]}),{valid:true,count:3,signatureCount:2});
 assert.equal(reviewSelection({...base,selected:[1,3]}).valid,false);
 assert.equal(reviewSelection({...base,selected:[9]}).valid,false);
});

test('generic pending clears only the selected staging coverage; legacy pending stays unchanged',async()=>{
 const {pendingMarkOptions,pendingMarkMessage}=await import('../src/components/review-selection.js');
 assert.deepEqual(pendingMarkOptions(true,'pending'),{clear_staging:true});
 for(const [generic,kind] of [[false,'pending'],[true,'human'],[true,'agent'],[true,'deferred']])assert.deepEqual(pendingMarkOptions(generic,kind),{});
 assert.equal(pendingMarkMessage({marked:2,unstaged_lines:3}),'Returned 2 eligible lines to pending; 3 lines removed from staging');
 assert.equal(pendingMarkMessage({marked:2,unstaged_lines:0}),'Returned 2 eligible lines to pending');
});
