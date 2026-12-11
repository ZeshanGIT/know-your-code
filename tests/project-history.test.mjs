import test from 'node:test';
import assert from 'node:assert/strict';
import {readOpenedAt,recordOpenedAt,sortProjects,resolveProject} from '../src/components/project-history.js';
const storage=()=>{const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}};
const projects=[{id:'b',name:'Beta',ledger_id:'lb'},{id:'a',name:'Alpha',ledger_id:'la'}];
const catalog={projects,default_project:'b'};
test('root always resolves to catalog; only explicit links open projects',()=>{
 assert.deepEqual(resolveProject(catalog,'','http://legacy'),{id:null,error:''});
 assert.equal(resolveProject(catalog,'?project=b','http://x').id,'b');
 assert.match(resolveProject(catalog,'?baseline=2','http://legacy').error,/explicit project/);
 assert.match(resolveProject(catalog,'?project=missing','http://x').error,/does not exist/);
 assert.match(resolveProject(catalog,'?project=','http://x').error,/does not exist/);
 assert.match(resolveProject(catalog,'?project=a&baseline=1&ledger=wrong','http://x').error,/different review ledger/);
 assert.match(resolveProject(catalog,'?project=a&highlight=id&ledger=wrong','http://x').error,/different review ledger/);
 assert.match(resolveProject(catalog,'?project=a&highlight=id','http://x').error,/different review ledger/);
 assert.match(resolveProject(catalog,'?highlight=x','http://x').error,/explicit project/);
});
test('recency is scoped to service and ledger; untouched projects sort by name',()=>{
 const s=storage();assert.deepEqual(sortProjects(projects,s,'service').map(p=>p.id),['a','b']);
 recordOpenedAt(s,'service',projects[0],100);assert.deepEqual(sortProjects(projects,s,'service').map(p=>p.id),['b','a']);
 assert.equal(readOpenedAt(s,'other',projects[0]),null);assert.equal(readOpenedAt(s,'service',{...projects[0],ledger_id:'new'}),null);
 recordOpenedAt(s,'service',projects[1],200);assert.deepEqual(sortProjects(projects,s,'service').map(p=>p.id),['a','b']);
});
test('malformed and blocked browser storage leave deterministic catalog usable',()=>{
 const broken={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};
 assert.doesNotThrow(()=>recordOpenedAt(broken,'s',projects[0],1));assert.deepEqual(sortProjects(projects,broken,'s').map(p=>p.id),['a','b']);
 const s=storage();s.setItem('review-tracker:s:b:lb:opened-at','not a time');assert.equal(readOpenedAt(s,'s',projects[0]),null);s.setItem('review-tracker:s:b:lb:opened-at','9000000000000000');assert.equal(readOpenedAt(s,'s',projects[0]),null);
});
