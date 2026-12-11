import test from 'node:test';
import assert from 'node:assert/strict';
import {filterUnits,groupUnits,unitDepth,visibilityKey} from '../src/components/signature-view.js';
const units=[
 {ord:0,parent:null,visibility:'pub',name:'Tr'},
 {ord:1,parent:0,visibility:'inherited',name:'method'},
 {ord:2,parent:null,visibility:'pub(in crate::a)',name:'scoped'},
 {ord:3,parent:null,visibility:'private',name:'hidden'},
];
test('visibility filter keeps the enclosing signature',()=>{
 assert.equal(visibilityKey('pub(in crate::a)'),'pub(in …)');
 const shown=filterUnits(units,'inherited');
 assert.deepEqual(shown.map(unit=>unit.name),['Tr','method']);
 assert.deepEqual(filterUnits(units,'all').length,4);
});
test('group by visibility keeps file order inside a bucket',()=>{
 const groups=groupUnits(units);
 assert.deepEqual(groups.map(group=>group.visibility),['pub','pub(in …)','private','inherited']);
 assert.deepEqual(groups[0].units.map(unit=>unit.name),['Tr']);
 assert.equal(unitDepth(units[1],units),1);
 assert.equal(unitDepth(units[0],units),0);
});
