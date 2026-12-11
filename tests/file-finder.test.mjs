import test from 'node:test';
import assert from 'node:assert/strict';
import {parseFileQuery,findFiles,displayFilePath} from '../src/components/file-finder.js';
const files=[{path:'code/crates/application/src/entry/mod.rs',source_id:'code',repo_path:'crates/application/src/entry/mod.rs'},{path:'code/src/mode.rs',source_id:'code',repo_path:'src/mode.rs'},{path:'docs/mod.rs',source_id:'docs',repo_path:'mod.rs'}],labels={code:'example-repo',docs:'example-docs'};
test('parses a pasted path and exact line or range without broadening',()=>{
 const path='example-repo/crates/application/src/entry/mod.rs';
 assert.deepEqual(parseFileQuery(`${path}:67`),{path,start:67,end:67,error:''});
 assert.deepEqual(parseFileQuery(`${path}:67-80`),{path,start:67,end:80,error:''});
 for(const input of [':0',':10-3',':5-7,9',':2x',':999999999999999999'])assert.ok(parseFileQuery(path+input).error);
});
test('matches repository, canonical and repository-relative paths and ranks exact names',()=>{
 const display=displayFilePath(files[0],labels);
 for(const query of [display,files[0].path,files[0].repo_path])assert.equal(findFiles(files,query,labels)[0].file.path,files[0].path);
 assert.equal(findFiles(files,'mode.rs',labels)[0].file.path,'code/src/mode.rs');
 assert.equal(findFiles(files,'appentrymod',labels)[0].file.path,files[0].path);
});
test('caps result count deterministically without changing file identities',()=>{
 const many=Array.from({length:100},(_,i)=>({path:`code/src/f${String(i).padStart(3,'0')}.rs`,source_id:'code',repo_path:`src/f${String(i).padStart(3,'0')}.rs`}));
 const found=findFiles(many,'',labels,10);assert.equal(found.length,10);assert.equal(found[0].file.path,'code/src/f000.rs');
});
test('exact case-sensitive paths win and duplicate display aliases remain distinguishable',()=>{
 const cases=[{path:'code/src/Foo.rs',source_id:'code',repo_path:'src/Foo.rs'},{path:'code/src/foo.rs',source_id:'code',repo_path:'src/foo.rs'}];
 assert.equal(findFiles(cases,'code/src/Foo.rs',labels)[0].file.path,'code/src/Foo.rs');
 assert.equal(findFiles(cases,'Foo.rs',labels)[0].file.path,'code/src/Foo.rs');
 const duplicates=[cases[0],{path:'other/src/Foo.rs',source_id:'other',repo_path:'src/Foo.rs'}];
 const found=findFiles(duplicates,'Foo.rs',{code:'repo',other:'repo'});
 assert.ok(found.every(item=>item.ambiguous));assert.notEqual(found[0].file.path,found[1].file.path);
});
