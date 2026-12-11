import test from 'node:test';
import assert from 'node:assert/strict';
import {bannerReport,dismissReport,reportDismissed,restoreReport} from '../src/components/report-policy.js';
const store=()=>{const data=new Map();return {getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)}};
test('automatic banner appears only for nonempty reopened evidence',()=>{
 assert.equal(bannerReport({highlight_id:'empty',reopened:{newly_reopened:0,outstanding_carried:0,outstanding:0,deleted:0}},null),null);
 assert.deepEqual(bannerReport({highlight_id:'latest',reopened:{deleted:1}},null),{id:'latest',source:'advance'});
 assert.deepEqual(bannerReport({highlight_id:'latest',reopened:{outstanding_carried:1}},null),{id:'latest',source:'advance'});
});
test('incoming stored evidence keeps its own identity, independent of latest advance',()=>{
 const latest={highlight_id:'latest',reopened:{newly_reopened:4}};
 assert.deepEqual(bannerReport(latest,{id:'custom',highlights:[{start:1}]}),{id:'custom',source:'incoming'});
 assert.deepEqual(bannerReport(latest,{id:'custom',deleted:[{start:2}]}),{id:'custom',source:'incoming'});
 assert.deepEqual(bannerReport(latest,{id:'latest',advance_result:true}),{id:'latest',source:'advance'});
 assert.deepEqual(bannerReport(latest,{id:'old',advance_result:true,deleted:[{baseline:1,start:2}]}),{id:'old',source:'incoming'});
 assert.deepEqual(bannerReport({highlight_id:'new',reopened:{newly_reopened:0,deleted:0}},{id:'old',advance_result:true,deleted:[{baseline:1,start:2}]}),{id:'old',source:'incoming'});
});
test('dismissal is scoped by project ledger and report and tolerates blocked storage',()=>{
 const storage=store();dismissReport(storage,'service:project:ledger','one');
 assert.equal(reportDismissed(storage,'service:project:ledger','one'),true);
 assert.equal(reportDismissed(storage,'service:project:ledger','two'),false);
 assert.equal(reportDismissed(storage,'service:project:other','one'),false);
 restoreReport(storage,'service:project:ledger','one');assert.equal(reportDismissed(storage,'service:project:ledger','one'),false);
 const blocked={getItem(){throw Error()},setItem(){throw Error()}};
 assert.doesNotThrow(()=>dismissReport(blocked,'x','one'));assert.equal(reportDismissed(blocked,'x','one'),false);
});
